import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { parse_command_line, print_command } from "../../src/shared/registry/index.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { WHERE_SHORT } from "../../src/commands/open_target.ts";

test("-t -b -w mean where and -c means container on every command that has the param", () => {
  for (const command of registry.list()) {
    for (const param of command.params ?? []) {
      // A where param with fewer values keeps the letters of the values it has, except its default, which takes no flag.
      if (param.name === "where") assert.deepEqual(param.short ?? {}, Object.fromEntries(Object.entries(WHERE_SHORT).filter(([value]) => (param.values as readonly string[]).includes(value) && value !== param.default)), command.id);
      if (param.name === "container" && !param.main) assert.equal(param.short, "c", command.id);
    }
  }
});

test("typed names are the dotted id except the family words and one-word commands", () => {
  const named = registry.list().filter((command) => command.name !== undefined).map((command) => `${command.id}=${command.name}`);
  assert.deepEqual(named.sort(), [
    "bookmark.open=bookmark",
    "browser.open_firefox_page=firefox",
    "chapter.go=chapter",
    "command.repeat=repeat",
    "copy.links=copylinks",
    "copy.tabs=copytabs",
    "copy.url=copy",
    "debug.perf=perf",
    "devtools.hints=devtools_hints",
    "devtools.move=devtools_move",
    "devtools.search=devtools_search",
    "devtools.tool=devtools_tool",
    "devtools.visual=devtools_visual",
    "find.open=find",
    "heading.go=heading",
    "help.issue=issue",
    "help.key=helpkey",
    "help.open=help",
    "hint.run=hint",
    "history.open=history",
    "mark.list=marks",
    "media.act=media",
    "mode.set=mode",
    "open.anything=anything",
    "open.clipboard=paste",
    "open.search=search",
    "open.tabs_list=pastetabs",
    "open.url=open",
    "page.item_action=item_action",
    "page.item_focus=item_focus",
    "page.screenshot=screenshot",
    "page.tree=tree",
    "popup.activate=popup_activate",
    "popup.close=popup_close",
    "popup.move=popup_move",
    "quickmark.list=quickmarks",
    "register.list=registers",
    "scroll.lines=scroll",
    "settings.set=set",
    "settings.toggle=toggle",
    "settings.unset=unset",
    "sidebar.close_item=sidebar_close_item",
    "sidebar.collapse=sidebar_collapse",
    "sidebar.down=sidebar_down",
    "sidebar.drop=sidebar_drop",
    "sidebar.duplicate=sidebar_duplicate",
    "sidebar.expand=sidebar_expand",
    "sidebar.filter=sidebar_filter",
    "sidebar.find_next=sidebar_find_next",
    "sidebar.find_prev=sidebar_find_prev",
    "sidebar.first=sidebar_first",
    "sidebar.inert=sidebar_inert",
    "sidebar.last=sidebar_last",
    "sidebar.leave=sidebar_leave",
    "sidebar.move_down=sidebar_move_down",
    "sidebar.move_up=sidebar_move_up",
    "sidebar.open=sidebar_open",
    "sidebar.select=sidebar_select",
    "sidebar.up=sidebar_up",
    "sidebar.visual=sidebar_visual",
    "tab.redo_close=redo",
    "tab.switch=tab",
    "zoom.set=zoom",
  ]);
  assert.equal(registry.find("s"), undefined);
});

test("prefills use the short flags", () => {
  const open = registry.get("open.url")!;
  assert.equal(print_command(open, { where: "tab" }, { open_param: "url" }), "open -t ");
  assert.equal(print_command(open, { where: "tab", container: "Family" }, { open_param: "url" }), "open -t -c=Family ");
  assert.equal(print_command(registry.get("hint.run")!, { action: "copy", filter: "links", rapid: true }), "hint -y -l -r");
  assert.equal(print_command(registry.get("copy.url")!, { format: "title" }), "copy -T");
  assert.equal(print_command(registry.get("scroll.to")!, { percent: 50, axis: "x" }), "scroll.to -x 50");
});

test("only page.reload decides `.` by its args", () => {
  assert.deepEqual(registry.list().filter((command) => typeof command.repeatable === "function").map((command) => command.id), ["page.reload"]);
});

test("only these commands record a jump, and the open commands only with where here", () => {
  const flagged = registry.list().filter((command) => command.jumps !== undefined);
  assert.deepEqual(flagged.map((command) => command.id).sort(), ["find.next", "find.prev", "heading.go", "mark.jump", "mark.step", "open.anything", "open.clipboard", "open.search", "open.url", "page.follow", "page.heading", "page.item", "scroll.to"]);
  for (const id of ["open.url", "open.search", "open.anything", "open.clipboard", "page.follow"]) {
    const jumps = registry.get(id)!.jumps as (args: Record<string, unknown>) => boolean;
    assert.deepEqual(["here", "tab", "background", "window"].map((where) => jumps({ where })), [true, false, false, false], id);
  }
  const item_jumps = registry.get("page.item")!.jumps as (args: Record<string, unknown>) => boolean;
  assert.deepEqual(["down", "up", "left", "right", "first", "last"].map((direction) => item_jumps({ direction })), [false, false, false, false, true, true], "page.item jumps only to the ends, as gg and G do");
  const mark_jumps = registry.get("mark.jump")!.jumps as (args: Record<string, unknown>) => boolean;
  assert.deepEqual(["a", "'", "A"].map((key) => mark_jumps({ key })), [true, true, false], "the router leaves global marks to global_mark_jump.ts");
});

test("only these commands opt out of `.`, so a new command repeats unless someone decides otherwise", () => {
  const opted_out = registry.list().filter((command) => command.repeatable === false).map((command) => command.id);
  assert.deepEqual(opted_out.sort(), [
    "browser.close_all", "browser.focus_page", "browser.open_firefox_page", "browser_module.install", "browser_module.update", "caret.find", "caret.move", "cmdline.clear", "cmdline.close", "cmdline.help", "cmdline.history", "cmdline.next_completion", "cmdline.open", "cmdline.prev_completion", "cmdline.submit",
    "command.repeat", "config.reload", "debug.perf", "debug.restart", "engine.show", "find.open", "find.page", "find.page_text", "find.strip", "frame.exit", "grab.cancel", "grab.drop", "grab.move", "grab.step", "help.issue", "help.key", "help.open", "help.whichkey", "hint.key", "list.keys", "list.leave", "list.move", "list.select", "macro.play", "macro.record", "macro.stop", "mark.add", "mark.clear", "mark.delete", "mark.jump", "mark.list", "mode.escape", "mode.insert", "mode.normal_once", "mode.pass_next", "mode.set", "mode.site",
    "native.install", "native.update", "open.anything", "page.jump", "page.print", "page.save_pdf", "page.screenshot", "permissions.grant", "quickmark.add", "quickmark.delete", "quickmark.list", "register.list", "register.paste", "settings.set", "settings.toggle", "settings.unset", "tab.act", "tab.redo_close", "tab.visual", "tabgroup.workspace", "text.edit_external", "vim.edit", "vim.enter", "vim.enter_insert", "vim.find", "vim.keys", "vim.move", "vim.operator", "vim.put", "vim.redo", "vim.repeat", "vim.replace", "vim.replace_mode", "vim.search", "vim.undo", "vim.visual", "visual.act", "visual.object", "visual.open", "workspace.close",
  ]);
});

test("the search keys run in caret and visual mode too, and the registry lets them", async () => {
  const { DEFAULT_KEYMAP } = await import("../../src/shared/keys/default_keymap.ts");
  for (const mode of ["caret", "visual"] as const) {
    for (const [key, id] of [["/", "find.open"], ["?", "find.open"], ["*", "find.open"], ["#", "find.open"], ["n", "find.next"], ["N", "find.prev"]] as const) {
      assert.equal((DEFAULT_KEYMAP[mode]![key] as { id: string }).id, id, `${mode} ${key}`);
      assert.ok(registry.get(id)!.modes?.includes(mode), `${mode} ${id}`);
    }
  }
});

test("a jump list step and a global mark jump leave the router no place to record", () => {
  // A router record before a step pushes the present place and puts the cursor back at the present, so <C-i> then finds nothing.
  assert.equal(registry.get("page.jump")!.jumps, undefined);
  // A global mark records in global_mark_jump.ts, in the window it lands in. A router record goes to the sender's window.
  const mark_jumps = registry.get("mark.jump")!.jumps as (args: Record<string, unknown>) => boolean;
  assert.equal(mark_jumps({ key: "A" }), false);
});
