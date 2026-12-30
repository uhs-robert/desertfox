// Renders the generated block of docs/keymap.md: a count line and one table per mode.

import { MODES, type CommandDef } from "../../src/shared/command.ts";
import type { BoundInvocation, KeyBinding } from "../../src/shared/invocation.ts";
import type { KeymapConfig, KeymapMode } from "../../src/shared/keymap.ts";
import { UNLISTED_KEYMAP_MODES } from "../../src/shared/keymap.ts";
import { print_command } from "../../src/shared/registry/print_command.ts";
import { cell, code } from "./splice.ts";

const MODE_ORDER: readonly KeymapMode[] = ["normal", "media", "item", "item_visual", "tab_visual", "grab", "sidebar", "popup", "devtools", "hint", "cmdline", "list", "list_tab", "list_mark", "list_quickmark", "list_session", "list_workspace", "list_bookmark", "list_history", "list_group", "list_window", "caret", "visual", "visual_line", "insert", "vim", "ignore", "browser", "window"];

type Lookup = { get(id: string): CommandDef | undefined };

type Row = { key: string; command: string; label: string; locked?: boolean };

// Whether a normal-mode key works on a locked page through the browser module. The generator derives it from the same pruned tree the module gets.
export type LockedKeys = (key: string) => boolean;

const printed = (step: BoundInvocation, registry: Lookup): string => {
  const command = registry.get(step.id);
  return command ? print_command(command, step.args ?? {}, { flags: "long" }) : step.id;
};

// The phrase for each known guard selector, by a part that names it. Any other guard reads generically.
const GUARD_PHRASES: readonly (readonly [string, string])[] = [
  ["[role=tree]", "while the focus is inside a tree"],
  ["[role=option]", "while a list item holds the focus"],
];
const guard_phrase = (selector: string): string => GUARD_PHRASES.find(([part]) => selector.includes(part))?.[1] ?? "while the page matches the key's guard";

function bound_row(key: string, binding: KeyBinding, registry: Lookup): Row {
  const steps: BoundInvocation[] = [binding].flat();
  const first = steps[0]!;
  // A guarded default key reads as the step it falls back to, with its guarded step in a note.
  const guarded = first.when_present !== undefined && first.fallback !== undefined;
  const texts = (guarded ? [first.fallback!] : steps).map((step) => printed(step, registry));
  const prompts = steps.some((step) => step.prompt) ? " (prompts)" : "";
  const guard_note = guarded ? ` (${guard_phrase(first.when_present!)}: ${code(printed(first, registry))})` : "";
  return {
    key,
    command: `${code(texts.join(" ; "))}${prompts}${guard_note}`,
    label: first.label ?? registry.get(first.id)?.label ?? "",
  };
}

function rows_of(mode: KeymapMode, keymap: KeymapConfig, registry: Lookup, locked?: LockedKeys): Row[] {
  return Object.entries(keymap[mode] ?? {}).flatMap(([key, binding]) => (binding ? [{ ...bound_row(key, binding, registry), ...(mode === "normal" && locked && { locked: locked(key) }) }] : []));
}

function table(rows: readonly Row[]): string {
  const marked = rows.some((row) => row.locked !== undefined);
  const lines = rows.map((row) => `| ${[code(row.key), row.command, row.label, ...(marked ? [row.locked ? "yes" : ""] : [])].map(cell).join(" | ")} |`);
  return marked ? ["| Key | Command | Label | Locked pages |", "| --- | --- | --- | --- |", ...lines].join("\n") : ["| Key | Command | Label |", "| --- | --- | --- |", ...lines].join("\n");
}

function groups_list(group_names: Record<string, string>): string {
  return Object.entries(group_names).map(([prefix, name]) => `- ${code(prefix)}: ${name}`).join("\n");
}

const NOT_MODES = ["group_names", "search_keys", "container_keys", "site_keys", "modifiers", "mode_parents"];

const listed = (keys: readonly string[]): string => {
  const codes = keys.map(code);
  return codes.length > 1 ? `${codes.slice(0, -1).join(", ")} and ${codes.at(-1)}` : codes.join("");
};

// One line for the keys a child mode takes from its parent: listing them would repeat the parent's table.
function parent_line(mode: KeymapMode, keymap: KeymapConfig): string {
  const link = keymap.mode_parents?.[mode];
  // The strip runs this mode, and its own note says what a key off the table does.
  if (!link || mode === "tab_visual") return "";
  const runs = link.leave ? `switches to ${link.parent} mode first and then runs as there` : `runs as in ${link.parent} mode`;
  // After a leave step a key runs in the parent mode, where the compile already checked it, so only a link without one filters.
  const filter = link.leave ? "" : ` A key of ${link.parent} mode comes here only when each command of the key runs in ${mode} mode.`;
  const unbound = Object.entries(keymap[mode] ?? {}).flatMap(([key, binding]) => (binding === null ? [key] : []));
  const blocks = unbound.length > 0 ? ` This mode unbinds ${listed(unbound)}.` : "";
  if (link.only) return `\n\nOf ${link.parent} mode, only ${listed(link.only)} also work here: each ${runs}.${filter}${blocks}`;
  return `\n\nEvery key of ${link.parent} mode that this table does not bind also works here: it ${runs}.${filter}${blocks}`;
}

// Prose that follows a mode's table, for keys the table cannot list because the config makes them.
const MODE_NOTES: Partial<Record<KeymapMode, string>> = {
  sidebar:
    "In the vertical tab strip, the container key groups of normal mode (`c` and `C` by default, from `container_keys` and `container_prefixes`) also work. The prefix makes the focused tab the active one and opens the group's which-key panel. The key then acts on that tab. Escape or a key the group lacks puts the old active tab back. These rows depend on the user's config, so they are not in the table.",
  window:
    "These keys need the browser module. It takes them in the whole Firefox window, text fields, the address bar, the sidebar and DevTools included, docked or in its own window, ahead of every other key on the same chord. Without a module that takes them, the same chord in the browser table runs. A page in ignore mode keeps them. Pass-next and a site's off and only rules do not stop them on web pages. A key you bind on one of these chords in another table, a site row that passes the chord and an unbind in `[browser]` take the default row away everywhere. On `<A-j>` and `<A-k>` the default chord of the browser table still beats a normal, insert or site row key and a pass on a page. A row of your own in `[window]` wins over every other table, and an empty text unbinds one.",
  list:
    "List mode is the command line with its keys on the list rows: Tab starts it on rows that have actions, such as tabs, marks, quickmarks, sessions, workspaces, bookmarks, history, tab groups and windows, and a letter acts on the row instead of typing. A letter that no key binds does nothing, and `i` goes back to typing.",
  list_tab:
    "Each key acts on the selected tabs, or on the highlighted tab when none is selected.",
  list_mark:
    "The key acts on the selected marks, or on the highlighted mark when none is selected.",
  list_quickmark:
    "The key acts on the selected quickmarks, or on the highlighted quickmark when none is selected. A quickmark that quickmarks.toml gives stays: the note shows why.",
  list_session:
    "`x` acts on the selected sessions, or on the highlighted session when none is selected. `r` asks for a new name and renames the highlighted session only: selected rows do not apply.",
  list_workspace:
    "`x` acts on the selected workspaces, or on the highlighted workspace when none is selected. `r` and `n` ask for a new name or number and act on the highlighted workspace only: selected rows do not apply. `n` also clears the selection, because a number can swap the numeric names of two workspaces. A workspace that another window shows stays out of the selection.",
  list_bookmark:
    "`x` and `M` act on the selected bookmarks, or on the highlighted bookmark when none is selected. `M` asks for a folder. `r` and `e` ask for a new title or address and act on the highlighted bookmark only: selected rows do not apply, and `e` starts with the current address. Each key acts on every copy of the row's address, as a picked bookmark does, except that `x` on a `bookmark` or `bookmark.remove` line with `--folder=` removes only the copies inside that folder. On `bookmark.move` the folder is the destination, so `x` there removes every copy. With nothing typed, the list shows the 20 newest bookmarks, so type a word before selecting all.",
  list_history:
    "`x` deletes every visit of the selected addresses, or of the highlighted one when none is selected. A bookmark, quickmark or mark at the address stays. The `open` list and the finder mix history rows with other rows: `x` acts on the selected history rows only, and the note counts the selected rows of another kind it skipped. A deleted page also leaves a list open in another window.",
  list_group:
    "`x` closes the selected groups and every shown tab in them, or the highlighted group when none is selected. `r` asks for a new title and renames the highlighted group only: selected rows do not apply. The list shows the groups of this window that hold a tab this workspace shows. It starts on `tabgroup.close`, and on `tabgroup.name` after `--group=`. The `ga` picker, `tga` and `tabgroup.close_others` stay plain lists.",
  list_window:
    "`x` closes the selected windows with their tabs, or the highlighted window when none is selected by the window's id, so a number that shifts after a close never changes which window a mark names. The list shows the windows of this privacy except the current one, and starts on `window.close`. `Wa` and `tab.attach` stay plain lists.",
  vim:
    "With Vim editing you edit a text box with Vim keys while the box keeps the focus. Press `<A-n>` in insert mode to start it, or Escape when the setting `vim_on_escape` is on. It starts in normal mode, where no key types. `i`, `a`, `o` and the change keys start insert mode inside the box, and Escape from that insert returns to normal mode, with the setting on or off. The badge reads VIM [N] in normal mode and VIM [I] in that insert. A digit is a count and `\"` starts a register name, so neither has a row of its own. Any other key that no row binds does nothing, apart from Tab, Shift+Tab, the function keys, Page Up, Page Down, Home, End and every chord with Ctrl, Alt or Meta. Escape after `d`, `c` or `y` cancels the operator and keeps the cursor in the box, and Escape with nothing pending leaves the box. In the command line, Vim editing starts with the same keys, and `j` and `k` there move through the list or the history as Down and Up do.",
  tab_visual:
    "These keys are the tab range of the focused vertical tab strip, which `v` starts there with the browser module on. A key this table does not bind ends the range and goes on as a sidebar key. A tab range also takes `c` and a container key (from `container_keys`, `c` by default), which reopens every tab of the range in that container and ends the range. A tab already in the container stays. There is no `C` row: it ends the range and acts on the focused tab. These rows depend on the user's config, so they are not in the table.",
};

export function render(keymap: KeymapConfig, registry: Lookup, locked?: LockedKeys): string {
  const missing = [...MODES, "browser", "window", ...Object.keys(keymap).filter((name) => !NOT_MODES.includes(name))].filter((mode) => !MODE_ORDER.includes(mode as KeymapMode));
  if (missing.length > 0) throw new Error(`MODE_ORDER in render.ts lacks the mode ${[...new Set(missing)].join(", ")}`);
  const by_mode = MODE_ORDER.filter((mode) => !UNLISTED_KEYMAP_MODES.includes(mode)).map((mode) => ({ mode, rows: rows_of(mode, keymap, registry, locked) })).filter((entry) => entry.rows.length > 0);
  const per_mode = by_mode.map(({ mode, rows }) => `${mode} ${rows.length}`).join(", ");
  const sections = by_mode.map(({ mode, rows }) => {
    const groups = mode === "normal" && keymap.group_names ? `\n\nWhich-key group names:\n\n${groups_list(keymap.group_names)}` : "";
    const note = MODE_NOTES[mode] ? `\n\n${MODE_NOTES[mode]}` : "";
    return `### ${mode}\n\n${table(rows)}${parent_line(mode, keymap)}${note}${groups}`;
  });
  const counts = `bound: ${by_mode.reduce((sum, { rows }) => sum + rows.length, 0)} (${per_mode})`;
  return [counts, ...sections].join("\n\n");
}
