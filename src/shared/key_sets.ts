// The keys of a place that is not a page of a tab: which commands are its own there. Named by command, so a rebound key works, and a command that is not named is not the place's own.

import type { BoundInvocation } from "./invocation.ts";
import type { LeafStep, TreeBranch, TreeLeaf, TreeNode } from "./prefix_tree.ts";

// Per command, the args it is limited to, each with every value that counts. Plain data: the background sends it to the panel's page code, which then holds no copy.
export type OwnKeys = Readonly<Record<string, Readonly<Record<string, readonly (string | boolean)[]>>>>;

// The sidebar panel of another add-on. Each command acts on the panel's page, apart from the two that move the focus out of it.
// The `vim.*` commands edit the panel's own text fields. `text.edit_external` stays out: its `editor_open` route is refused for a panel.
// Left out on purpose, though they act on the page: what records (marks, macros, media), what starts a mode with no way back here (items, frames, grabs), and what sends the panel's text to the web (`visual.act` search, `visual.open`). `cmdline.open` and a typed `find.open` draw the line over the page, not in the panel. Of `cmdline.open` only the bare `:` stays: a key that types text into the line (`;u`, `A`, `sh`, `tM`) would run a command of the tab or of media from the panel.
export const ADDON_PANEL_KEYS: OwnKeys = {
  "scroll.lines": {}, "scroll.pixels": {}, "scroll.pages": {}, "scroll.to": {}, "scroll.align": {}, "page.send_key": {},
  "hint.run": {
    action: ["here", "background", "hover", "focus", "double_click", "copy", "copy_text", "copy_selector", "copy_html", "caret", "visual"],
    filter: ["clickable", "all", "every", "buttons", "inputs", "links", "prose", "scrollable", "headings"],
  },
  "hint.key": {}, "page.click": {},
  "cmdline.open": { text: [""] }, "find.open": {}, "find.next": {}, "find.prev": {},
  "caret.move": {}, "caret.find": {}, "visual.object": {}, "visual.act": { action: ["yank", "swap"] }, "copy.links": {},
  "page.focus_input": {}, "page.focus_field": {}, "page.focus_link": {}, "page.heading": {}, "page.blur": {},
  "mode.set": { mode: ["normal", "insert", "ignore", "caret", "visual", "visual_line"] },
  "mode.insert": {}, "mode.escape": {}, "mode.pass_next": {}, "mode.normal_once": {}, "register.paste": {},
  "help.whichkey": {},
  "vim.enter": {}, "vim.enter_insert": {}, "vim.move": {}, "vim.search": {}, "vim.find": {}, "vim.operator": {}, "vim.edit": {},
  "vim.replace": {}, "vim.replace_mode": {}, "vim.put": {}, "vim.visual": {}, "vim.repeat": {}, "vim.undo": {}, "vim.redo": {},
  "pane.focus": {}, "pane.focus_side": {},
};

// The toolbar or address bar popup of another add-on: the panel's keys less `:` and the two that move the focus out, as no key of a popup runs on the tab. `/` and `?` still open the line over the page to search the popup.
// Pure, so the page code's bundles that import this file drop both rows, as the background sends them.
const without = (own: OwnKeys, ids: readonly string[]): OwnKeys => Object.fromEntries(Object.entries(own).filter(([id]) => !ids.includes(id)));
// `F` and `;B` open a background tab, which the popup gate refuses, so no hint pick of a popup does that.
export const ADDON_POPUP_KEYS: OwnKeys = /* @__PURE__ */ (() => ({ ...without(ADDON_PANEL_KEYS, ["cmdline.open", "pane.focus", "pane.focus_side"]), "hint.run": { ...ADDON_PANEL_KEYS["hint.run"], action: ADDON_PANEL_KEYS["hint.run"]!.action!.filter((action) => action !== "background") } }))();

// The AI chatbot's page: a web page where Firefox runs `content.js` itself. The panel's keys, with `visual.act` for every action but `ask` (it would ask the chatbot about its own page) and `menu` (the chat has no context menu to open, and the key would leave visual mode before it refused), less the keys that draw the line over the page (`:`, `/`, `?`), which the chat has no frame to host.
export const CHAT_PAGE_KEYS: OwnKeys = /* @__PURE__ */ (() => ({ ...without(ADDON_PANEL_KEYS, ["cmdline.open", "find.open"]), "visual.act": { action: ["yank", "swap", "search"] } }))();

// An arg that the table limits counts as empty text when it is not there (the bare `:` has no `text`), so a default the table does not know never passes. A value that is no plain one is a context source, whose text can be the tab's.
export const is_own_key = (own: OwnKeys, { id, args = {}, prompt }: Pick<BoundInvocation, "id" | "args" | "prompt">): boolean =>
  Object.hasOwn(own, id) && !prompt && Object.entries(own[id]!).every(([name, values]) => values.includes((args[name] ?? "") as string)) && Object.values(args).every((value) => typeof value !== "object");

// A guarded key counts only when every choice behind its guards does, as the guards read the page.
const every_step = ({ steps, otherwise }: TreeLeaf, passes: (step: LeafStep) => boolean): boolean => steps.every(passes) && (!otherwise || every_step(otherwise, passes));
const is_own_leaf = (own: OwnKeys, leaf: TreeLeaf): boolean => every_step(leaf, ({ invocation }) => is_own_key(own, invocation));

// The tree cut to the leaves that `keep` accepts. Undefined when none is left.
export function only_leaves(keep: (leaf: TreeLeaf) => boolean, node: TreeBranch): TreeBranch | undefined {
  const children: Record<string, TreeNode> = {};
  for (const [token, child] of Object.entries(node.children)) {
    const kept = child.kind === "branch" ? only_leaves(keep, child) : keep(child) ? child : undefined;
    if (kept) children[token] = kept;
  }
  return Object.keys(children).length === 0 ? undefined : { ...node, children };
}

// The tree with the place's own keys alone, for a list. Undefined when none is left.
export const only_own_keys = (own: OwnKeys, node: TreeBranch): TreeBranch | undefined => only_leaves((leaf) => is_own_leaf(own, leaf), node);

// A leaf as the chatbot's page code runs it. Its own keys stay. Any other one goes to the background whole, which runs it on the tab when every step may go there (`Ea`, `Ex`) and refuses it with a toast otherwise, so a sequence never runs half and no key is silent.
export const chat_leaf_in_place = (own: OwnKeys, leaf: TreeLeaf): TreeLeaf => (is_own_leaf(own, leaf) ? leaf : { ...leaf, steps: leaf.steps.map((step) => ({ ...step, runs_in: "background" as const })) });

// A leaf of `sidebar_panel` commands in every arm of its guards, which the router sends to the tab.
const runs_on_tab_from_panel = (leaf: TreeLeaf, runs_on_tab: (invocations: readonly BoundInvocation[]) => boolean): boolean =>
  leaf.steps.every(({ invocation }) => invocation.id.startsWith("sidebar_panel.")) && runs_on_tab(leaf.steps.map(({ invocation }) => invocation)) && (!leaf.otherwise || runs_on_tab_from_panel(leaf.otherwise, runs_on_tab));

// The keys of the chatbot page's list: its own keys, and every key whose steps `walks` says run on the tab its window shows (`Ea`, `Ex`, `J`). A guarded key counts only when each arm of its guards does.
const walks_leaf = (leaf: TreeLeaf, walks: (invocations: readonly BoundInvocation[]) => boolean): boolean => leaf.steps.length > 0 && walks(leaf.steps.map(({ invocation }) => invocation)) && (!leaf.otherwise || walks_leaf(leaf.otherwise, walks));
export const only_walked_keys = (own: OwnKeys, walks: (invocations: readonly BoundInvocation[]) => boolean, node: TreeBranch): TreeBranch | undefined => only_leaves((leaf) => is_own_leaf(own, leaf) || walks_leaf(leaf, walks), node);

// The keys of a sidebar panel's list: its own keys, and the keys of `sidebar_panel` commands that run on the tab its window shows (`Eb`, `Ex`). Picked by command and by the router's answer, so a rebound key shows and `EE`, which asks for a value in the line, does not. A guarded key counts only when each arm of its guards does.
export const only_panel_list_keys = (own: OwnKeys, runs_on_tab: (invocations: readonly BoundInvocation[]) => boolean, node: TreeBranch): TreeBranch | undefined =>
  only_leaves((leaf) => is_own_leaf(own, leaf) || runs_on_tab_from_panel(leaf, runs_on_tab), node);

// `copy.url` runs in a page but means the tab's address, which the background can read.
const may_leave = ({ runs_in, invocation }: LeafStep): boolean => runs_in === "background" || invocation.id === "copy.url";

// A leaf as the place's page code runs it, for each leaf of a tree from the outside in, a leaf's `otherwise` too. Its own one stays. One of background steps alone goes to the background, which decides where it runs. Any other, also one whose choices differ, keeps its key and does nothing: without the leaf the tail of its sequence would run as a key of its own.
export function leaf_in_place(own: OwnKeys, leaf: TreeLeaf): TreeLeaf {
  if (is_own_leaf(own, leaf)) return leaf;
  return every_step(leaf, may_leave) ? { ...leaf, steps: leaf.steps.map((step) => ({ ...step, runs_in: "background" })) } : { kind: "leaf", steps: [] };
}
