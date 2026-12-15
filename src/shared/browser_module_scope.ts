// Which normal-mode keys DesertFox runs on a locked page through the browser module, where no content script can run (see docs/design/browser_module.md, "Keys on locked pages").
// The set is derived from the registry, never listed by hand: a command that runs in the background and needs no page, minus the deny list. The background prunes the compiled normal tree to the leaves of that set for the module's state, and checks each run request against the full tree again.

import type { CommandDef } from "./command.ts";
import type { BoundInvocation } from "./invocation.ts";
import type { AddressTree, MacroMode, ModuleHello, NativeLeaf, PageHintAction, PageHintFilter, ScopeNode, ScopeTree, TabRangeKeyKind } from "./browser_module_protocol.ts";
import { CAPTURE_NATIVES, check_module_args, GRAB_SOURCE_FILTERS, has_hello_feature, is_key_token, is_module_command_id, MAX_ADDRESS_TREES, MAX_ADDRESS_TREE_SITES, MAX_COUNT, MAX_SEQUENCE_KEYS, MODE_KEY_COMMAND_IDS, module_runs_visual_hints, validate_scope_tree } from "./browser_module_protocol.ts";
import { about_pattern_of, matches_about_pattern } from "./match_pattern.ts";
import { normal_tree_for, unguarded_columns_for } from "./site/site_columns.ts";
import { keymap_while_recording, with_stop_for_record } from "./macro_stop_key.ts";
import { create_matcher } from "./keys/matcher.ts";
import { resolve_mode_parents } from "./keys/mode_parents.ts";
import { ANY_KEY, COMPILED_KEYMAP_VERSION, current_keymap } from "./prefix_tree.ts";
import type { CompiledKeymap, LeafStep, TreeBranch, TreeLeaf, TreeNode } from "./prefix_tree.ts";

// Background commands that still make no sense with no DesertFox page: a mode needs a page to hold it, and `frame.exit` a frame to leave.
const DENIED_IDS: readonly string[] = ["media.act", "frame.exit"];
// `sidebar.`, `popup.` and `devtools.` commands run only in the module, in the sidebar, in Firefox's menus and in DevTools, and refuse in the extension.
const DENIED_GROUPS: readonly string[] = ["mode.", "sidebar.", "popup.", "devtools."];

export function runs_on_locked_pages(command: Pick<CommandDef, "id" | "runs_in" | "needs">): boolean {
  if (command.runs_in !== "background" || command.needs?.includes("content")) return false;
  return !DENIED_IDS.includes(command.id) && !DENIED_GROUPS.some((group) => command.id.startsWith(group));
}

export const locked_page_command_ids = (commands: Iterable<CommandDef>): Set<string> => new Set([...commands].filter(runs_on_locked_pages).map((command) => command.id));

// Checks a command's args through the one validator and gives them back with every default filled, or undefined when the registry refuses them.
export type CheckCommandArgs = (id: string, args: Record<string, unknown> | undefined) => Record<string, unknown> | undefined;

// A guard asks about the page's focus or content, which a locked page cannot answer.
const has_guard = (leaf: TreeLeaf): boolean => leaf.when_focus !== undefined || leaf.when_present !== undefined || leaf.otherwise !== undefined || leaf.otherwise_page !== undefined;

// A default key may guard a focused list item of a site and fall back to its plain step. A locked page has no site list to focus, so the key runs the fallback there. A guard with no fallback, or one that hands the key to the page, stays a guard.
export const without_list_guard = (leaf: TreeLeaf): TreeLeaf => (leaf.when_present !== undefined && leaf.when_focus === undefined && leaf.otherwise !== undefined && leaf.otherwise_page === undefined ? leaf.otherwise : leaf);

// A content command with a background command of the same params that does the same from what the browser lists of the tab. On a locked page the leaf runs the variant, so the keymap binds one command and the page code runs where it exists.
// `copy.page` cannot read the page's canonical or short link, so those two formats give the address. `copy.page_links` asks the module for the page's links (`page_links.read`). The find commands run through the module's Finder.
export const LOCKED_VARIANTS: Readonly<Record<string, string>> = { "copy.url": "copy.page", "copy.links": "copy.page_links", "find.open": "find.page", "find.next": "find.page_next", "find.prev": "find.page_prev" };

// Every step is a command of the set or has a variant in it, so the router runs the whole leaf with no page. A step that prompts opens the address bar (`address_bar.open`), which needs no page either.
const runs_without_page = (step: LeafStep, allowed: ReadonlySet<string>): boolean => {
  const variant = LOCKED_VARIANTS[step.invocation.id];
  return variant !== undefined ? allowed.has(variant) : step.runs_in === "background" && allowed.has(step.invocation.id);
};
export const forwards_leaf = (leaf: TreeLeaf, allowed: ReadonlySet<string>): boolean => !has_guard(leaf) && leaf.steps.length > 0 && leaf.steps.every((step) => step.leave !== true && runs_without_page(step, allowed));

// A key that opens the command line: the bare `:`, or one with text typed in whose first word is a command of the locked-page set (`tM` types `tab.move --offset=`). The background opens the line over the locked page as a panel, else the address bar (`background/cmdline_panel.ts`).
// Text for any other command is left out, because that command needs a page. That keeps `A` on the page.
// `heading` is the one word that runs in the page yet opens the line here: the module lists the headings (`page_headings.read`) and the background runs the pick through it (`page_heading.go`).
export const MODULE_LINE_WORDS: readonly string[] = ["heading", "media"];
// The word of `;;`. It opens the line only for a module that says `cmdline_hints`, so the background adds it to the allowed words for such a module alone.
export const HINT_LINE_WORD = "hint";
export const opens_line_leaf = (leaf: TreeLeaf, allowed: ReadonlySet<string>): boolean => line_text_of(leaf, allowed) !== undefined;

// The text a line key types, or undefined when the leaf opens no line on a locked page.
export const line_text_of = (leaf: TreeLeaf, allowed: ReadonlySet<string>): string | undefined => {
  const step = leaf.steps.length === 1 ? leaf.steps[0] : undefined;
  if (has_guard(leaf) || step?.invocation.id !== "cmdline.open" || step.capture !== undefined || step.register !== undefined) return undefined;
  const text = step.invocation.args?.["text"];
  if (text === undefined || text === "") return "";
  const word = typeof text === "string" ? text.split(" ", 1)[0]! : undefined;
  if (word === undefined || !(allowed.has(word) || MODULE_LINE_WORDS.includes(word))) return undefined;
  // Args after `hint` (`;u` types `hint --custom `) may map to no page hint, and the panel would open only to refuse on Enter. The text alone cannot say, so only the bare word opens the line.
  return word === HINT_LINE_WORD && (text as string).trim() !== word ? undefined : (text as string);
};

// The mode command and the modes the module enters itself, as native commands. Item and insert mode stay out: they need DesertFox's page code.
export const MODE_COMMAND_ID = "mode.set";
const MODE_ENTRIES: Readonly<Record<string, Pick<NativeLeaf, "native" | "args">>> = {
  caret: { native: "mode.caret", args: {} },
  visual: { native: "mode.visual", args: { line: 0 } },
  visual_line: { native: "mode.visual", args: { line: 1 } },
};
// Whether the module runs a native command, given whether its hello says `mode_keys`. A command added after the first module version waits for that feature, so an older module never gets a tree with a command it does not define (it refuses the whole tree for one). With no hello yet only the first commands are on.
export type NativeAllowed = (id: string) => boolean;
export const native_allowed_by = (takes_mode_keys: boolean): NativeAllowed => (id) => takes_mode_keys || !(MODE_KEY_COMMAND_IDS as readonly string[]).includes(id);
const ALL_NATIVE: NativeAllowed = () => true;

// A percent seek has no default count, so its args fail the check without one. The leaf stays a native with the count left out, and the module fills the typed count (`50a%`) through the count rule.
function percent_seek_args(invocation: LeafStep["invocation"], check_args: CheckCommandArgs): Record<string, unknown> | undefined {
  if (invocation.id !== "media.act" || invocation.args?.["value"] !== "percent") return undefined;
  const probed = check_args(invocation.id, { ...invocation.args, times: 1 });
  if (!probed) return undefined;
  const { times: _probe, ...without_count } = probed;
  return without_count;
}

// A leaf of one step that the module runs itself (the protocol's command list), with its args filled and checked by the registry. A capture is allowed for the natives of `CAPTURE_NATIVES` only: the leaf names the arg and leaves it out, and the module fills it from the key typed.
// A `mode.set` leaf for caret, visual or line visual mode becomes the module's own mode command. The caller turns that off by refusing `mode.set` in `check_args`, for a module that does not say the `v` hello feature.
export function native_leaf(leaf: TreeLeaf, check_args: CheckCommandArgs, allowed: NativeAllowed = ALL_NATIVE): NativeLeaf | undefined {
  if (has_guard(leaf) || leaf.steps.length !== 1) return undefined;
  const { invocation, capture, register, count_rule } = leaf.steps[0]!;
  if (register !== undefined || invocation.prompt !== undefined) return undefined;
  if (capture === undefined && invocation.id === MODE_COMMAND_ID) {
    const mode = check_args(MODE_COMMAND_ID, invocation.args)?.["mode"];
    const entry = typeof mode === "string" && Object.hasOwn(MODE_ENTRIES, mode) ? MODE_ENTRIES[mode] : undefined;
    // Ignore and insert mode are the module's own `mode.set` command, below.
    // `keep: 1` tells a module that has the `caret_keep` feature to start visual mode over a selection. An older module ignores the arg and starts caret mode.
    const keeps_selection = entry?.native === "mode.caret" && check_args(MODE_COMMAND_ID, invocation.args)?.["keep"] === "selection";
    if (entry) return { ...entry, args: { ...entry.args, ...(keeps_selection && { keep: 1 }) }, ...(count_rule !== "ignore" && { count_rule }) };
  }
  if (!is_module_command_id(invocation.id) || !allowed(invocation.id)) return undefined;
  const captured = capture === undefined ? undefined : CAPTURE_NATIVES[invocation.id];
  if (capture !== undefined && captured?.param !== capture) return undefined;
  const filled = check_args(invocation.id, captured ? { ...invocation.args, [captured.param]: captured.sample } : invocation.args) ?? percent_seek_args(invocation, check_args);
  // The module moves the PDF viewer's page where it is. Its args carry no place, so a leaf that opens a tab stays the page code's.
  if (invocation.id === "page.follow" && filled?.["where"] !== "here") return undefined;
  const args = filled && check_module_args(invocation.id, filled);
  if (!args?.ok) return undefined;
  const { [captured?.param ?? ""]: _sample, ...kept } = args.value;
  return { native: invocation.id, args: captured ? kept : args.value, ...(captured && { capture: captured.param }), ...(count_rule !== "ignore" && { count_rule }) };
}

// A leaf that starts hints, which run only in DesertFox's page code.
export const is_hint_leaf = (leaf: TreeLeaf): boolean => leaf.steps.some((step) => step.invocation.id === "hint.run");

// `/` and `?` open the find line. `*` and `#` search the selected text and open nothing.
const opens_find_line = (step: LeafStep): boolean => step.invocation.id === "find.open" && step.invocation.args?.["source"] !== "word";

// A leaf whose line opens through the router, not `cmdline.open`: a key whose command prompts for a value (`o`), or a find key.
export const prompts_or_opens_find = (leaf: TreeLeaf): boolean => leaf.steps.some((step) => step.invocation.prompt !== undefined || opens_find_line(step));

// A forward leaf after which the line opens: a line key (`:`, `tM`), a find key, or a key whose command prompts for a value (`o`).
const prompts_or_opens_line = (leaf: TreeLeaf, allowed: ReadonlySet<string>): boolean => opens_line_leaf(leaf, allowed) || prompts_or_opens_find(leaf);

type Pruning = { allowed: ReadonlySet<string>; check_args: CheckCommandArgs; native_allowed: NativeAllowed; line_keys: string[]; hint_keys: string[]; find_keys: string[] };


function prune_node(node: TreeNode, depth: number, path: readonly string[], pruning: Pruning): ScopeNode | undefined {
  if (node.kind === "leaf") {
    node = without_list_guard(node);
    const native = native_leaf(node, pruning.check_args, pruning.native_allowed);
    if (native) return native;
    if (!forwards_leaf(node, pruning.allowed) && !opens_line_leaf(node, pruning.allowed)) {
      if (is_hint_leaf(node) && !path.includes("")) pruning.hint_keys.push(path.join(" "));
      return undefined;
    }
    // A path through a capture key (the empty token) names no keys the module could match it by.
    if (prompts_or_opens_line(node, pruning.allowed) && !path.includes("")) pruning.line_keys.push(path.join(" "));
    if (node.steps.some(opens_find_line) && !path.includes("")) pruning.find_keys.push(path.join(" "));
    return "forward";
  }
  if (depth >= MAX_SEQUENCE_KEYS) return undefined;
  const children = prune_children(node, depth + 1, path, pruning);
  return Object.keys(children).length > 0 ? { children } : undefined;
}

function prune_children(branch: TreeBranch, depth: number, path: readonly string[], pruning: Pruning): Record<string, ScopeNode> {
  return Object.fromEntries(Object.entries(branch.children).flatMap(([token, child]) => {
    const kept = prune_node(child, depth, [...path, token], pruning);
    return kept === undefined ? [] : [[token, kept]];
  }));
}

// The leaves of one normal tree that a locked page can run. The global tree and the tree of each about: address both go through here, so a rule that maps a leaf for locked pages maps it on every tree. A key that leads only to other leaves is left out, so the page or Firefox keeps it. The bare command line key stays, as a forward leaf.
function scope_tree_from(root: TreeBranch | undefined, allowed: ReadonlySet<string>, check_args: CheckCommandArgs, native_allowed: NativeAllowed): ScopeTree {
  const pruning: Pruning = { allowed, check_args, native_allowed, line_keys: [], hint_keys: [], find_keys: [] };
  const children = root ? prune_children(root, 1, [], pruning) : {};
  return { children, register_keys: true, ...(pruning.line_keys.length > 0 && { line_keys: pruning.line_keys }), ...(pruning.hint_keys.length > 0 && { hint_keys: pruning.hint_keys }), ...(pruning.find_keys.length > 0 && { find_keys: pruning.find_keys }) };
}

// The global tree: the normal tree with no site rule applied. A tree of an older format has another shape, so it gives no keys until the background recompiles.
export const scope_tree_of = (keymap: CompiledKeymap | undefined, allowed: ReadonlySet<string>, check_args: CheckCommandArgs, native_allowed: NativeAllowed = ALL_NATIVE): ScopeTree => scope_tree_from(current_keymap(keymap)?.modes.normal, allowed, check_args, native_allowed);

// The normal tree of an about: address under the site rules that match it, or undefined when the rules turn DesertFox off there. Never used for a private tab.
export function normal_tree_at(keymap: CompiledKeymap | undefined, address: string): TreeBranch | undefined | "off" {
  const current = current_keymap(keymap);
  if (!current) return undefined;
  const page = normal_tree_for(current.modes.normal, unguarded_columns_for(current, address));
  return page.all_off ? "off" : page.tree;
}

// The entry the module takes for an address: the longest pattern that covers it, an exact pattern before a prefix pattern of the same length. The module has a copy of this rule (`address_entry` in desertfox-browser.js).
export function address_entry_of(entries: readonly AddressTree[], address: string): AddressTree | undefined {
  let best: { entry: AddressTree; length: number; exact: boolean } | undefined;
  for (const entry of entries) {
    for (const site of entry.sites) {
      const about = about_pattern_of(site);
      if (!about || !matches_about_pattern(site, address)) continue;
      const [length, exact] = [about.base.length, !about.prefix];
      if (!best || length > best.length || (length === best.length && exact && !best.exact)) best = { entry, length, exact };
    }
  }
  return best?.entry;
}

// The keymap a run request is matched against for the page the key came from. `published` is the list of trees last written to the module's state, so the run check and the module cut the caps at the same pages. On an about: address in a normal tab that has a published entry, it holds the normal tree under that address's site rules. Any other page, and a page with no entry, get the keymap as it is, as the module takes the global tree there.
export function keymap_for_page(keymap: CompiledKeymap | undefined, page: { url: string | undefined; incognito: boolean } | undefined, published: readonly AddressTree[], recording = false): CompiledKeymap | undefined {
  const current = current_keymap(keymap);
  if (!current || !page?.url?.startsWith("about:") || page.incognito) return keymap_while_recording(keymap, recording);
  if (!address_entry_of(published, page.url)) return keymap_while_recording(keymap, recording);
  const root = normal_tree_at(current, page.url);
  // The stop key goes on after the site binds, as on a page: a bind under the record key would otherwise replace it.
  const normal = root === "off" ? { kind: "branch" as const, children: {} } : root && recording ? with_stop_for_record(root) : root;
  const { normal: _, ...others } = current.modes;
  return { ...current, modes: { ...others, ...(normal && { normal }) } };
}

// One tree for each distinct outcome of the about: site rules, with every rule pattern that gives it. An exact pattern is judged at its own address and a prefix pattern at its base plus `?`, an address that no exact rule covers, so the two never share a tree by accident. The module takes the entry `address_entry_of` names. Past MAX_ADDRESS_TREES distinct trees the later patterns keep the global tree, in the module and in the run check alike.
export function address_trees_of_keymap(keymap: CompiledKeymap | undefined, allowed: ReadonlySet<string>, check_args: CheckCommandArgs, native_allowed: NativeAllowed = ALL_NATIVE, recording = false): AddressTree[] {
  const groups = new Map<string, AddressTree>();
  for (const site of new Set((current_keymap(keymap)?.site_rules ?? []).map((rule) => rule.site))) {
    const about = about_pattern_of(site);
    if (!about) continue;
    const root = normal_tree_at(keymap, about.prefix ? `${about.base}?` : about.base);
    const tree = root === "off" ? { children: {} } : scope_tree_from(root && recording ? with_stop_for_record(root) : root, allowed, check_args, native_allowed);
    if (!validate_scope_tree(tree).ok) continue;
    const key = JSON.stringify([tree, root === "off"]);
    const group = groups.get(key);
    if (group) {
      if (group.sites.length < MAX_ADDRESS_TREE_SITES) group.sites.push(site);
    } else if (groups.size < MAX_ADDRESS_TREES) groups.set(key, { sites: [site], tree, ...(root === "off" && { off: true as const }) });
  }
  return [...groups.values()];
}

// The scope tree in the shape `create_matcher` walks, for the module's bundle. A leaf keeps its scope node in `scope`, and a forward leaf has no steps.
export type MatcherLeaf = TreeLeaf & { scope: "forward" | NativeLeaf };
export function matcher_keymap_of(tree: ScopeTree): CompiledKeymap {
  const branch = (node: ScopeTree): TreeBranch => ({ kind: "branch", children: Object.fromEntries(Object.entries(node.children).map(([token, child]) => [token, typeof child === "string" || "native" in child ? ({ kind: "leaf", steps: [], scope: child } satisfies MatcherLeaf) : branch(child)])) });
  return { format_version: COMPILED_KEYMAP_VERSION, modes: { normal: branch(tree) }, mode_indicator: "off", which_key_delay_ms: 0, toast_ms: 0, toast_error_ms: 0 };
}

// A keymap mode's rows (`KeymapModeRow`) in the same shape, under the mode's own name, so the module walks them as it walks the tree. A leaf keeps its op in `op`. Both validators refuse a row that begins another, so no leaf sits where a branch goes.
export type RowsMatcherLeaf = TreeLeaf & { op: string };
export function rows_matcher_keymap_of(mode: string, rows: readonly { keys: readonly string[]; op: string }[]): CompiledKeymap {
  const root: TreeBranch = { kind: "branch", children: {} };
  // Defined, not assigned, so a `__proto__` token stays a key and sets no prototype.
  const put = (at: TreeBranch, token: string, node: TreeNode): void => void Object.defineProperty(at.children, token, { value: node, enumerable: true, writable: true, configurable: true });
  for (const { keys, op } of rows) {
    let at = root;
    for (const token of keys.slice(0, -1)) {
      if (!Object.hasOwn(at.children, token)) put(at, token, { kind: "branch", children: {} });
      at = at.children[token] as TreeBranch;
    }
    const leaf: RowsMatcherLeaf = { kind: "leaf", steps: [], op };
    put(at, keys.at(-1)!, leaf);
  }
  return { format_version: COMPILED_KEYMAP_VERSION, modes: { [mode]: root }, mode_indicator: "off", which_key_delay_ms: 0, toast_ms: 0, toast_error_ms: 0 };
}

// The steps of a leaf with the typed count, as the content script sends them (`counted_invocations` in content/run_content.ts). The router applies each step's count rule.
// For a locked page each step names its variant, if it has one.
export const counted_steps = (steps: readonly LeafStep[], count: number | undefined): BoundInvocation[] =>
  steps.map(({ invocation, count_rule }) => {
    const counted = count === undefined || count_rule === "ignore" ? invocation : { ...invocation, count };
    const variant = LOCKED_VARIANTS[counted.id];
    return variant === undefined ? counted : { ...counted, id: variant };
  });

// One normalized key token, as the protocol's key rows take it.
const KEY_TOKEN = /^[^\s\p{Cc}\p{Cf}]{1,24}$/u;

// `hint` marks a refused hint key, so the background can say why hints do not run on the page.
export type ResolvedRun = { ok: true; leaf: TreeLeaf; count: number | undefined } | { ok: false; problem: string; shown?: true; hint?: true };

// Matches a run request's keys against the full normal tree, never the module's copy, so a stale or forged copy cannot run a key the keymap does not bind there now.
// The keys must reach a leaf with the last token, with no count or hold typed among them, and the leaf must run with no page. A register (`"a`) may start the keys: the matcher checks its name and fills it into the steps that take one.
// A problem marked `shown` is one the user caused and is told about.
export function resolve_run(keymap: CompiledKeymap | undefined, keys_text: string, count: number, allowed: ReadonlySet<string>): ResolvedRun {
  const matched = matched_leaf(keymap, keys_text, count);
  if (!matched.ok) return matched;
  const { leaf } = matched;
  if (!forwards_leaf(leaf, allowed) && !opens_line_leaf(leaf, allowed)) return { ok: false, problem: `${keys_text.split(" ").join("")} needs a page DesertFox runs on`, shown: true, ...(is_hint_leaf(leaf) && { hint: true as const }) };
  return matched;
}

// The leaf the keys reach with the last token in the full normal tree, with a captured key filled in. A register may start the keys, as `resolve_run` says.
function matched_leaf(keymap: CompiledKeymap | undefined, keys_text: string, count: number): ResolvedRun {
  const keys = keys_text.split(" ");
  if (keys.length > MAX_SEQUENCE_KEYS || !keys.every((key) => KEY_TOKEN.test(key))) return { ok: false, problem: "the keys are not a key sequence" };
  if (!Number.isInteger(count) || count < 0 || count > MAX_COUNT) return { ok: false, problem: "the count is out of range" };
  const current = current_keymap(keymap);
  if (!current?.modes.normal) return { ok: false, problem: "DesertFox has no keymap yet", shown: true };
  const matcher = create_matcher(current);
  const label = keys.join("");
  for (const [index, token] of keys.entries()) {
    const result = matcher.feed("normal", token);
    const last = index === keys.length - 1;
    if (result.kind_ === "pending" && !last && result.count === undefined && result.held_ === undefined) continue;
    if (result.kind_ !== "match" || !last || result.count !== undefined || result.held_ !== undefined || result.keys?.length !== keys.length) break;
    return { ok: true, leaf: without_list_guard(result.leaf), count: count === 0 ? undefined : count };
  }
  return { ok: false, problem: `${label} is not a key DesertFox runs here`, shown: true };
}

// The leaf of a native key the module reports while a macro records (`macro.step`), matched against the full normal tree as a run request is. Only a leaf the module runs itself counts, so a forwarded key, which the router records, is never recorded twice. No register starts a native key.
export function native_leaf_of(keymap: CompiledKeymap | undefined, keys_text: string, count: number, check_args: CheckCommandArgs): { leaf: TreeLeaf; count: number | undefined } | undefined {
  if (keys_text.startsWith('"')) return undefined;
  const matched = matched_leaf(keymap, keys_text, count);
  if (!matched.ok || native_leaf(matched.leaf, check_args) === undefined) return undefined;
  // `native_leaf` checks a capture with its sample key, so the key typed is checked here.
  const typed_fits = matched.leaf.steps.every((step) => step.capture === undefined || check_args(step.invocation.id, step.invocation.args) !== undefined);
  return typed_fits ? { leaf: matched.leaf, count: matched.count } : undefined;
}

// The action of a page hint session (see `page_hints.want`) for the hint key the module matched on one of Firefox's own pages, matched again against the full normal tree.
// With `hf` (the `filters` flag) it also maps the click filters `;b ;a ;t ;i` and the focus keys `;fs ;fh ;fi ;s`. With `hx` (the `states` flag) it maps hover, double click and download, such as `;hb`, `;2b` and `;dl`. With `ht` (the `texts` flag) it maps the text copies `;yt`, `;yh` and `;yc` and the picture copy `;yi`. With `hint_frames` it maps the frame keys `;ff`, `;hf` and `;yf`. With `visuals` (a module with `visual_hints` and `visual_mode`) it maps `;v` and `;V`. With `hint_media` it maps the media keys `;m` and `;ym`. With `hint_context_menu` (`context_menus`) it maps `;c` and its filter keys. With `hint_grab` (`grabs`) it maps `;gg`, and with `hint_grab_move` (`grab_moves`) also the other `;g` keys and the `;G` keys.
// Only a lone `hint.run` step maps: a plain click, a tab, a background tab or a window, or a copy of a link's address, and with a module of the `hb` feature (`links`) also a click on links alone, the same on images and a session that repeats (`rapid`). Any other action, filter or arg value needs DesertFox's page code, so it is refused.
export type PageHintChoice = { ok: true; action: PageHintAction; filter?: PageHintFilter; rapid?: true } | { ok: false; problem: string };
const PAGE_HINT_REFUSAL = "This hint does not run on this page";
const ANY_ELEMENT_FILTERS: readonly unknown[] = [undefined, "all", "clickable"];
const LINK_FILTERS: readonly unknown[] = [...ANY_ELEMENT_FILTERS, "links"];
// The registry fills every hint arg, so these are the values that change nothing on such a page. `frames` stays free: the page's own frames get no labels, and an `all_frames` set means nothing to a session of one document. `rapid` is read apart.
const PLAIN_HINT_ARGS: Record<string, readonly unknown[]> = { text: [undefined, ""], register: [undefined, ""] };
// What each action does with an image's address. `here` on images is the click of `;I`, which opens the image in a tab.
const IMAGE_ACTIONS: Readonly<Record<string, PageHintAction>> = { here: "tab", tab: "tab", background: "background", window: "window", copy: "yank" };
// Only these actions repeat: each pick goes on with no page of its own to change. `tab` is not one, because its pick selects the new tab and that ends the session, so a rapid `tab` is accepted and runs one pick.
const RAPID_ACTIONS: readonly PageHintAction[] = ["background", "yank"];

// The hello features that change which page hint keys a module runs. A flag left out reads as false, the same as a module without the feature. `links` is `hint_links`, the `hb` feature, and `items` is `item_mode`.
export type HintFeatures = { links?: boolean; filters?: boolean; states?: boolean; texts?: boolean; frames?: boolean; visuals?: boolean; media?: boolean; inspects?: boolean; grabs?: boolean; media_modes?: boolean; grab_moves?: boolean; items?: boolean; context_menus?: boolean };

// Every field is set, in one fixed order, so two results compare by their JSON.
export const hint_features_of = (hello: Pick<ModuleHello, "level" | "off"> | undefined): Required<HintFeatures> => ({
  links: has_hello_feature(hello, "hint_links"),
  filters: has_hello_feature(hello, "hint_filters"),
  states: has_hello_feature(hello, "hint_states"),
  texts: has_hello_feature(hello, "hint_texts"),
  frames: has_hello_feature(hello, "hint_frames"),
  visuals: module_runs_visual_hints(hello),
  media: has_hello_feature(hello, "hint_media"),
  inspects: has_hello_feature(hello, "hint_inspect"),
  grabs: has_hello_feature(hello, "hint_grab"),
  media_modes: has_hello_feature(hello, "hint_media_mode"),
  grab_moves: has_hello_feature(hello, "hint_grab_move"),
  items: has_hello_feature(hello, "item_mode"),
  context_menus: has_hello_feature(hello, "hint_context_menu"),
});

export function page_hint_action_of(keymap: CompiledKeymap | undefined, keys_text: string, features: HintFeatures = {}): PageHintChoice {
  const keys = keys_text.split(" ");
  if (keys.length > MAX_SEQUENCE_KEYS || !keys.every((key) => KEY_TOKEN.test(key))) return { ok: false, problem: "the keys are not a key sequence" };
  const current = current_keymap(keymap);
  if (!current?.modes.normal) return { ok: false, problem: "DesertFox has no keymap yet" };
  const matcher = create_matcher(current);
  let leaf: TreeLeaf | undefined;
  for (const [index, token] of keys.entries()) {
    const result = matcher.feed("normal", token);
    const last = index === keys.length - 1;
    if (result.kind_ === "pending" && !last && result.count === undefined && result.register_keys_ === undefined && result.held_ === undefined) continue;
    if (result.kind_ === "match" && last && result.count === undefined && result.held_ === undefined && result.keys?.length === keys.length) leaf = result.leaf;
    break;
  }
  if (features.items && leaf && is_item_pick(leaf)) return { ok: true, action: "item", filter: "lists" };
  const step = leaf && !has_guard(leaf) && leaf.steps.length === 1 ? leaf.steps[0] : undefined;
  if (!step || step.invocation.id !== "hint.run" || step.capture !== undefined || step.invocation.prompt !== undefined) return { ok: false, problem: PAGE_HINT_REFUSAL };
  return page_hint_choice_of(step.invocation.args, features);
}

// `I` on a module with `item_mode` (`items`): the item mode list pick and its landing, with every arg at its default, so a site's own item selector or another landing stays refused. The module starts item mode itself on the picked list.
const ITEM_PICK_ARGS: Readonly<Record<string, unknown>> = { action: "enter_item", filter: "lists", text: "", register: "", items: "", row_only: false, rapid: false };
const ITEM_LANDING_ARGS: Readonly<Record<string, unknown>> = { direction: "current", selector: "", link: "", extent: "", times: 1, hover: false, extend: false };
const same_args = (args: Record<string, unknown> | undefined, want: Readonly<Record<string, unknown>>, free: readonly string[]): boolean =>
  args !== undefined && Object.entries(args).every(([name, value]) => free.includes(name) || (Object.hasOwn(want, name) && want[name] === value));
function is_item_pick(leaf: TreeLeaf): boolean {
  const [pick, landing] = leaf.steps;
  if (has_guard(leaf) || leaf.steps.length !== 2 || !pick || !landing || leaf.steps.some((step) => step.capture !== undefined || step.invocation.prompt !== undefined)) return false;
  return pick.invocation.id === "hint.run" && same_args(pick.invocation.args, ITEM_PICK_ARGS, ["frames"]) && landing.invocation.id === "page.item" && same_args(landing.invocation.args, ITEM_LANDING_ARGS, []);
}

// The same mapping for the args of a typed `hint` line, after the registry checked them (every default filled in). A key binding and a typed line with the same args get the same choice, and any arg the page route does not map refuses.
export function page_hint_choice_of(args: Record<string, unknown> | undefined, features: HintFeatures = {}): PageHintChoice {
  const { links: extended = false, filters = false, states = false, texts = false, frames = false, visuals = false, media = false, inspects = false, grabs = false, media_modes = false, grab_moves = false, context_menus = false } = features;
  const { action: given_action, filter, frames: _frames, rapid, ...rest } = args ?? {};
  const action = given_action ?? "here";
  if (!Object.entries(rest).every(([name, value]) => Object.hasOwn(PLAIN_HINT_ARGS, name) && PLAIN_HINT_ARGS[name]!.includes(value))) return { ok: false, problem: PAGE_HINT_REFUSAL };
  if (rapid !== undefined && typeof rapid !== "boolean") return { ok: false, problem: PAGE_HINT_REFUSAL };
  const choice = (context_menus && context_menu_choice(action, filter)) || (grabs && grab_choice(action, filter, grab_moves)) || (media && media_choice(given_action, filter, media_modes)) || (visuals && visual_choice(action, filter)) || (frames && frame_choice(given_action, filter, inspects)) || (texts && text_choice(action, filter)) || (states && state_choice(action, filter)) || (filters && element_choice(action, filter)) || (extended ? extended_choice(action, filter) : plain_choice(action, filter));
  const repeats = choice !== undefined && choice.filter !== "frames" && choice.filter !== "media" && RAPID_ACTIONS.includes(choice.action);
  if (!choice || (rapid === true && !(extended && (repeats || choice.action === "tab")))) return { ok: false, problem: PAGE_HINT_REFUSAL };
  return { ok: true, ...choice, ...(rapid === true && repeats && { rapid: true as const }) };
}

type Mapped = { action: PageHintAction; filter?: PageHintFilter };

const plain_choice = (action: unknown, filter: unknown): Mapped | undefined => {
  if (action === "here" && ANY_ELEMENT_FILTERS.includes(filter)) return { action: "follow" };
  if ((action === "tab" || action === "background") && LINK_FILTERS.includes(filter)) return { action };
  if (action === "copy" && LINK_FILTERS.includes(filter)) return { action: "yank" };
  return undefined;
};

// The filters of a module with `hf`. `;s` (`grab_swipe` on swipeable boxes) is the focus of a scroll target, the same as `;fs`. A copy of text and the media, drag and frame filters stay refused.
const CLICK_FILTERS: readonly unknown[] = ["buttons", "every", "prose", "inputs"];
const FOCUS_FILTERS: readonly unknown[] = ["inputs", "scrollable", "headings", "swipeable"];
const element_choice = (action: unknown, filter: unknown): Mapped | undefined => {
  if (action === "here" && CLICK_FILTERS.includes(filter)) return { action: "follow", filter: filter as PageHintFilter };
  if (action === "focus" && FOCUS_FILTERS.includes(filter)) return { action: "focus", filter: filter as PageHintFilter };
  if (action === "grab_swipe" && filter === "swipeable") return { action: "focus", filter: "swipeable" };
  return undefined;
};

// What each action of `hx` takes. A double click leaves links out, as on the web, and a download takes a link's or an image's own address. A hover names its filter too, so a request never leaves it to the module.
export const STATE_FILTERS: Readonly<Record<string, readonly unknown[]>> = { hover: ["links", "buttons", "every", "prose", "inputs"], double_click: ["buttons", "every", "prose", "inputs"], download: ["links", "images"] };
const state_choice = (action: unknown, filter: unknown): Mapped | undefined =>
  typeof action === "string" && Object.hasOwn(STATE_FILTERS, action) && STATE_FILTERS[action]!.includes(filter) ? { action: action as PageHintAction, filter: filter as PageHintFilter } : undefined;

// What each action of `ht` takes. `;yi` takes the `images` filter and no other. The web's `all` filter of `;yt` has no module copy: it maps to `every`, the boxes `;yh` and `;yc` label, so the three keys label the same targets. The copies never repeat (`RAPID_ACTIONS`).
export const TEXT_FILTERS: Readonly<Record<string, readonly unknown[]>> = { copy_text: ["all", "every"], copy_html: ["every"], copy_selector: ["every"], copy_image: ["images"] };
const text_choice = (action: unknown, filter: unknown): Mapped | undefined =>
  typeof action === "string" && Object.hasOwn(TEXT_FILTERS, action) && TEXT_FILTERS[action]!.includes(filter) ? { action: action as PageHintAction, filter: action === "copy_image" ? "images" : "every" } : undefined;

// What `;ff`, `;hf` and `;yf` run on a module with `hint_frames`, and `;of` on one that also has `hint_inspect` (`inspects`). The registry takes `focus` for the frames filter when no action is given, so an absent action is a focus. Any other action on frames (`;xf` delete, a click) stays refused. The copy is the frame's own address and never repeats.
const FRAME_ACTIONS: Readonly<Record<string, PageHintAction>> = { focus: "focus", hover: "hover", copy: "yank" };
const frame_choice = (given_action: unknown, filter: unknown, inspects: boolean): Mapped | undefined => {
  const action = given_action ?? "focus";
  if (filter !== "frames" || typeof action !== "string") return undefined;
  if (action === "inspect") return inspects ? { action: "inspect", filter: "frames" } : undefined;
  return Object.hasOwn(FRAME_ACTIONS, action) ? { action: FRAME_ACTIONS[action]!, filter: "frames" } : undefined;
};

// What `visual_hints` takes: the caret and visual keys of `;v` and `;V`, on prose only. A module says it only with `visual_mode`, and `page_hint_action_of` is told so by `visuals`.
const visual_choice = (action: unknown, filter: unknown): Mapped | undefined => ((action === "caret" || action === "visual") && filter === "prose" ? { action, filter } : undefined);

// What `;m` and `;ym` run on a module with `hint_media`: a pick plays or pauses the element, or copies its web address. The registry takes `play_pause` for the media filter when no action is given. `;M` (`enter_media`) starts the media mode at the pick on a module that also has `hint_media_mode` (`media_modes`). A mute needs a web page's media code, so it stays refused.
const MEDIA_HINT_ACTIONS: Readonly<Record<string, PageHintAction>> = { play_pause: "follow", copy: "yank" };
const media_choice = (given_action: unknown, filter: unknown, media_modes: boolean): Mapped | undefined => {
  const action = given_action ?? "play_pause";
  if (filter === "media" && action === "enter_media" && media_modes) return { action: "media_mode", filter: "media" };
  return filter === "media" && typeof action === "string" && Object.hasOwn(MEDIA_HINT_ACTIONS, action) ? { action: MEDIA_HINT_ACTIONS[action]!, filter: "media" } : undefined;
};

// What `hint_context_menu` takes: the right click of `;c`. The web's default `clickable` filter and `all` name no filter, as `follow` does. The module takes no other filter.
const CONTEXT_MENU_FILTERS: readonly unknown[] = ["links", "images", "buttons", "every", "prose", "inputs"];
const context_menu_choice = (action: unknown, filter: unknown): Mapped | undefined => {
  if (action !== "context_menu") return undefined;
  if (ANY_ELEMENT_FILTERS.includes(filter)) return { action: "context_menu" };
  return CONTEXT_MENU_FILTERS.includes(filter) ? { action: "context_menu", filter: filter as PageHintFilter } : undefined;
};

// What `hint_grab` takes: `;gg`, the grab of a draggable element. The module runs the target pass itself after the source pick, so `drop` never maps from a key. With `hint_grab_move` (`grab_moves`) it also takes the other `;g` sources (`;ga`, `;gb`, `;gt`, `;gi`, `;gI`, `;gm`) and `;Gg` with the same sources.
const grab_choice = (action: unknown, filter: unknown, grab_moves: boolean): Mapped | undefined => {
  if (action === "grab" && filter === "draggable") return { action: "grab", filter: "draggable" };
  if (!grab_moves || (action !== "grab" && action !== "grab_move") || !(GRAB_SOURCE_FILTERS as readonly unknown[]).includes(filter)) return undefined;
  return { action, filter: filter as PageHintFilter };
};

const extended_choice = (action: unknown, filter: unknown): Mapped | undefined => {
  if (filter === "images") return typeof action === "string" && Object.hasOwn(IMAGE_ACTIONS, action) ? { action: IMAGE_ACTIONS[action]!, filter: "images" } : undefined;
  if (action === "here" && filter === "links") return { action: "follow", filter: "links" };
  if (action === "window" && LINK_FILTERS.includes(filter)) return { action: "window" };
  // The filter on a copy tells the module that the extension reads the picks (`page_links.read`), so it does not copy by itself as it did for an extension from before.
  if (action === "copy" && LINK_FILTERS.includes(filter)) return { action: "yank", filter: "links" };
  return plain_choice(action, filter);
};

// ---- The tab range in the vertical strip (see docs/design/browser_module.md, "Tab range in the strip").

const RANGE_MOVES: readonly unknown[] = ["down", "up", "first", "last"];
const START_RANGE: BoundInvocation = { id: "tab.visual", args: { action: "start_selected" } };
const END_RANGE: BoundInvocation = { id: "tab.visual", args: { action: "end" } };
const ends_mode = ({ id, args }: BoundInvocation): boolean => id === "mode.escape" || (id === "mode.set" && args?.["mode"] === "normal");
const plain_leaf = (node: TreeNode | undefined): node is TreeLeaf =>
  node?.kind === "leaf" && !has_guard(node) && node.steps.every((step) => step.capture === undefined && step.register === undefined && step.invocation.prompt === undefined);

// A leaf whose last step opens the command line for its text.
const asks_last = (node: TreeNode | undefined): node is TreeLeaf => {
  if (node?.kind !== "leaf") return false;
  const last = node.steps.at(-1);
  return last?.invocation.prompt !== undefined && last.capture === undefined && last.register === undefined && plain_leaf({ ...node, steps: node.steps.slice(0, -1) });
};

function leaf_at(node: TreeNode | undefined, keys: readonly string[]): TreeLeaf | undefined {
  let at = node;
  for (const key of keys) at = at?.kind === "branch" && Object.hasOwn(at.children, key) ? at.children[key] : undefined;
  return plain_leaf(at) || asks_last(at) ? at : undefined;
}

// ---- Macro steps of the module's own modes (see docs/design/browser_module.md, "Keys on locked pages", the recording points).

// The tree of a mode as the table of that mode reads it: the media mode with its parent's keys resolved in (`media_rows_of`), the caret and item modes as compiled (`caret_rows_of`, `item_rows_of`).
function mode_tree_of(keymap: CompiledKeymap | undefined, mode: MacroMode): TreeNode | undefined {
  const current = current_keymap(keymap);
  if (!current) return undefined;
  return mode === "media" ? resolve_mode_parents(current.modes, current.mode_parents).media : (current.modes as Record<string, TreeNode | undefined>)[mode];
}

// The character a key token types into a capture leaf (`f x`), as the key matcher reads it: one code point, or a space for <Space>.
export const captured_char_of = (token: string): string | undefined => (token === "<Space>" ? " " : [...token].length === 1 ? token : undefined);
// The key token that types a captured character, or undefined for one no key row can hold.
export const token_of_captured_char = (char: string): string | undefined => (char === " " ? "<Space>" : [...char].length === 1 && is_key_token(char) ? char : undefined);

// The leaf at `keys` of a mode's tree, with an item list guard taken off as `item_rows_of` takes it. The caller checks that the keys are a row of the table it sent.
// A character the branch does not bind reaches its ANY_KEY leaf, which then holds the character in its captured param, as the key matcher fills it.
export function mode_leaf_at(keymap: CompiledKeymap | undefined, mode: MacroMode, keys: readonly string[]): TreeLeaf | undefined {
  let at = mode_tree_of(keymap, mode);
  let typed_char: string | undefined;
  for (const key of keys) {
    if (at?.kind !== "branch") at = undefined;
    else if (Object.hasOwn(at.children, key)) at = at.children[key];
    else at = (typed_char = captured_char_of(key)) === undefined ? undefined : at.children[ANY_KEY];
  }
  if (at?.kind !== "leaf" || keys.length === 0) return undefined;
  const leaf = without_list_guard(at);
  if (typed_char === undefined) return leaf;
  const fill = (step: LeafStep): LeafStep => (step.capture ? { ...step, invocation: { ...step.invocation, args: { ...step.invocation.args, [step.capture]: typed_char } } } : step);
  return { ...leaf, steps: leaf.steps.map(fill) };
}

// Whether keys a module reported are the record row `row`, where a row's last ANY_KEY stands for the character typed into its capture leaf.
// ANY_KEY is the empty token, so a plain equality would let an empty reported key stand for the character.
export const is_row_of = (row: readonly string[], keys: readonly string[]): boolean => row.length === keys.length && row.every((key, index) => (key === ANY_KEY ? index === row.length - 1 && captured_char_of(keys[index]!) !== undefined : key === keys[index]));

// The trees a key of the strip's tab range comes from: `sidebar` for the key that starts it, `tab_visual` for a key of the range.
export type RangeTree = "sidebar" | "tab_visual";

// What a key of the strip's range runs, or undefined for a key it does not run. In the `sidebar` tree only `sidebar.visual` and `sidebar.drop` count. For `sidebar.visual` the module has made the focused tab the active one, so the range starts there.
// In the `tab_visual` tree every step must move the range, act on it (at most once) or leave the mode. The strip has no page mode to leave, so a leave step, and the end of an action, become the range's own end. A refused action stops before the end, so the range stays.
// A leaf may also end in one prompted `tab.act`, its `line`, behind a `tab.visual keep`: the line takes the focus out of the strip, so the range has to be over with its tabs still selected. Its kind is `act`, because the keys of a selection with no range are the `act` rows only.
// `drop` marks the `sidebar.drop` leaf (`strip_drop`): it has no invocation of its own, since the extension builds the `tab.act` move from the focused tab the module names.
export function range_run_of(keymap: CompiledKeymap | undefined, mode: RangeTree, keys: readonly string[]): { kind: TabRangeKeyKind; invocations: BoundInvocation[]; line?: BoundInvocation; drop?: true } | undefined {
  const leaf = leaf_at((current_keymap(keymap)?.modes as Record<string, TreeNode | undefined> | undefined)?.[mode], keys);
  if (!leaf || keys.length === 0) return undefined;
  const invocations = leaf.steps.map((step) => step.invocation);
  if (asks_last(leaf)) {
    const [line, ...before] = invocations.toReversed();
    const [keep, ...more] = before.filter((invocation) => !ends_mode(invocation));
    const keeps_range = keep?.id === "tab.visual" && keep.args?.["action"] === "keep" && more.length === 0;
    return mode === "tab_visual" && line?.id === "tab.act" && keeps_range ? { kind: "act", invocations: [keep], line } : undefined;
  }
  if (mode === "sidebar") {
    if (invocations.length !== 1) return undefined;
    if (invocations[0]!.id === "sidebar.drop") return { kind: "act", invocations: [], drop: true };
    return invocations[0]!.id === "sidebar.visual" ? { kind: "move", invocations: [START_RANGE] } : undefined;
  }
  const moves = invocations.filter(({ id, args }) => id === "tab.visual" && RANGE_MOVES.includes(args?.["action"]));
  const acts = invocations.filter(({ id }) => id === "tab.act");
  const mode_leaves = invocations.filter(ends_mode);
  // The range is checked once, before the first step. A close moves the focus out of the range, so a second action would act on that tab.
  if (acts.length > 1 || moves.length + acts.length + mode_leaves.length !== invocations.length) return undefined;
  const kind = acts.length > 0 ? "act" : mode_leaves.length > 0 ? "end" : "move";
  return { kind, invocations: [...invocations.filter((invocation) => !ends_mode(invocation)), ...(kind === "move" ? [] : [END_RANGE])] };
}
