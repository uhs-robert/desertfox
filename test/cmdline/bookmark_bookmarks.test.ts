// List mode on bookmark rows: Tab starts it, x and M act on the marked rows or the highlighted one, and r and e act on the highlighted one through the value picker. A row stands for every copy of its address.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_session } from "./session_with_list.ts";
import { create_completer } from "../../src/shared/completion/sources.ts";
import type { Peek } from "../../src/shared/completion/live.ts";
import { create_live_source } from "../../src/shared/completion/live.ts";
import { create_word_lookup } from "../../src/shared/completion/word_lookup.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { check_args_shape } from "../../src/shared/registry/check_shape.ts";
import { parse_command_line } from "../../src/shared/registry/command_line.ts";
import { command_meta } from "../../src/shared/registry/commands_file.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import type { CompleteItemsAnswer } from "../../src/shared/messages/content.ts";

const COMMANDS = registry.list().map(command_meta);
const lookup = create_word_lookup(COMMANDS, {});
const SOURCES = { search_engines: [], containers: [] };

const make = async (line: string, answers: Record<string, CompleteItemsAnswer["items"]>) => {
  const live = create_live_source({
    ask: async (kind) => ({ items: answers[kind] ?? [] }) as CompleteItemsAnswer,
    tabs: () => [],
    groups: () => [],
    all_tabs: () => [],
    on_ready: () => session.source_ready(),
  });
  const session = create_session({
    history: [],
    parse: (text) => parse_command_line(lookup, text, SOURCES),
    peek: ((kind) => (kind === "tabs" || kind === "groups" ? undefined : live.peek(kind))) as Peek,
    complete: create_completer(lookup, COMMANDS, {}, SOURCES, "normal", live),
    precheck: (invocation) => {
      const command = lookup.find(invocation.id);
      const checked = command && check_args_shape(command, invocation.args, SOURCES);
      return checked && !checked.ok && checked.missing_param !== undefined ? checked.error : undefined;
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  session.open(line);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return Object.assign(session, { live });
};

const FOLDERS = ["Bookmarks Toolbar", "Other Bookmarks / Work"];
const ROWS = [
  { title: "Arch Wiki", url: "https://wiki.archlinux.org/", folders: [0], id: "guidarch0001" },
  { title: "Rust book", url: "https://doc.rust-lang.org/book/", folders: [1, 0], id: "guidrust0001" },
  { title: "Dash -odd", url: "https://odd.test/a b", folders: [0], id: "guidodd00001" },
];
const answer = (rows = ROWS) => ({ rows, folders: FOLDERS });

const highlighted_title = (session: Awaited<ReturnType<typeof make>>) => session.get_rows()[session.get_selected()]?.name;
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

test("Tab with into_list on a bookmark line starts list mode, and x removes the highlighted bookmark by guid", async () => {
  const session = await make("bookmark ", { bookmarks: answer() });
  session.run("cmdline.next_completion", { into_list: true });
  assert.equal(session.get_prompt(), "bookmark: ");
  assert.equal(session.get_mode(), "list_bookmark");
  const effect = session.run("bookmark.remove", undefined, { param: "id" });
  assert.deepEqual(effect.kind === "run_verb" && effect.invocations, [{ id: "bookmark.remove", args: { id: "guidarch0001" } }]);
});

test("the flag value lists of rename, edit_url and move start list mode too", async () => {
  for (const line of ["bookmark.rename --bookmark=", "bookmark.edit_url --bookmark=", "bookmark.move --bookmark="]) {
    const session = await make(line, { bookmarks: answer() });
    session.run("cmdline.next_completion", { into_list: true });
    assert.equal(session.get_mode(), "list_bookmark", line);
  }
});

test("x removes every marked bookmark with one call each, and each call passes the schema", async () => {
  const session = await make("bookmark ", { bookmarks: answer() });
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "all" });
  const effect = session.run("bookmark.remove", undefined, { param: "id" });
  const calls = effect.kind === "run_verb" ? effect.invocations : [];
  assert.deepEqual(calls.map((call) => call.args), [{ id: "guidarch0001" }, { id: "guidrust0001" }, { id: "guidodd00001" }]);
  for (const call of calls) assert.equal(check_args(registry.get("bookmark.remove")!, call.args ?? {}).ok, true);
});

test("x on a line with --folder= sends the folder with each guid, and a line without one sends none", async () => {
  for (const [line, folder] of [['bookmark.remove --folder="Other Bookmarks / Work" ', "Other Bookmarks / Work"], ['bookmark --folder="Other Bookmarks / Work" ', "Other Bookmarks / Work"], ["bookmark.remove ", undefined]] as const) {
    const session = await make(line, { bookmarks: answer() });
    session.run("cmdline.next_completion", { into_list: true });
    session.run("list.select", { action: "all" });
    const effect = session.run("bookmark.remove", undefined, { param: "id" });
    const calls = effect.kind === "run_verb" ? effect.invocations : [];
    assert.ok(calls.length > 0, line);
    for (const call of calls) {
      assert.equal(call.args?.folder, folder, line);
      assert.equal(check_args(registry.get("bookmark.remove")!, call.args ?? {}).ok, true);
    }
  }
});

test("x on a line that does not parse sends no run and shows the parse error", async () => {
  const session = await make('bookmark.remove --folder="Bookmarks Toolbar" --folder="Other Bookmarks / Work" ', { bookmarks: answer() });
  session.run("cmdline.next_completion", { into_list: true });
  assert.equal(session.get_mode(), "list_bookmark");
  session.run("list.select", { action: "all" });
  const effect = session.run("bookmark.remove", undefined, { param: "id" });
  assert.equal(effect.kind, "render");
  assert.equal(session.get_message(), "folder is set twice");
});

test("a row with no guid takes no mark and x does nothing on it", async () => {
  const session = await make("bookmark ", { bookmarks: answer([{ title: "No id", url: "https://noid.test/", folders: [0] }] as never) });
  session.run("cmdline.next_completion", { into_list: true });
  const effect = session.run("bookmark.remove", undefined, { param: "id" });
  assert.equal(effect.kind, "render");
});

test("M opens the folder picker and moves every marked bookmark, one call each", async () => {
  const session = await make("bookmark ", { bookmarks: answer() });
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "toggle" });
  session.run("list.select", { action: "toggle" });
  session.run("list.move", { to: "last" });
  const opened = session.run("bookmark.move", undefined, { param: "folder" });
  assert.equal(opened.kind, "render");
  assert.equal(session.get_prompt(), "folder: ");
  session.edit("Other Bookmarks / Work");
  const effect = session.run("cmdline.submit", undefined);
  const calls = effect.kind === "run_verb" ? effect.invocations : [];
  assert.deepEqual(calls.map((call) => call.args), [{ folder: "Other Bookmarks / Work", id: "guidarch0001" }, { folder: "Other Bookmarks / Work", id: "guidrust0001" }]);
  for (const call of calls) assert.equal(check_args(registry.get("bookmark.move")!, call.args ?? {}).ok, true);
});

test("r asks for the new title and renames the highlighted bookmark only, whatever is marked, with no prefill", async () => {
  const session = await make("bookmark ", { bookmarks: answer() });
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "all" });
  session.run("list.move", { to: "next" });
  assert.equal(session.run("bookmark.rename", undefined, { param: "title" }).kind, "render");
  assert.equal(session.get_prompt(), "title: ");
  assert.equal(session.get_text(), "");
  session.edit("Rust, the book");
  const effect = session.run("cmdline.submit", undefined);
  const calls = effect.kind === "run_verb" ? effect.invocations : [];
  assert.deepEqual(calls, [{ id: "bookmark.rename", args: { title: "Rust, the book", id: "guidrust0001" } }]);
  assert.equal(check_args(registry.get("bookmark.rename")!, calls[0]!.args ?? {}).ok, true);
});

test("e opens the picker with the highlighted bookmark's address and changes only that bookmark", async () => {
  const session = await make("bookmark ", { bookmarks: answer() });
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "all" });
  session.run("list.move", { to: "last" });
  session.run("bookmark.edit_url", undefined, { param: "url" });
  assert.equal(session.get_prompt(), "url: ");
  assert.equal(session.get_text(), "https://odd.test/a b");
  session.edit("https://odd.test/c d");
  const effect = session.run("cmdline.submit", undefined);
  const calls = effect.kind === "run_verb" ? effect.invocations : [];
  assert.deepEqual(calls, [{ id: "bookmark.edit_url", args: { url: "https://odd.test/c d", id: "guidodd00001" } }]);
  assert.equal(check_args(registry.get("bookmark.edit_url")!, calls[0]!.args ?? {}).ok, true);
});

test("Escape from the e picker leaves the list text as it was", async () => {
  const session = await make("bookmark ", { bookmarks: answer() });
  session.run("cmdline.next_completion", { into_list: true });
  const before = session.get_text();
  session.run("bookmark.edit_url", undefined, { param: "url" });
  session.run("mode.escape", undefined);
  assert.equal(session.get_prompt(), "bookmark: ");
  assert.equal(session.get_text(), before);
});

test("after a rename the row keeps its guid, so the cursor stays on it", async () => {
  const answers = { bookmarks: answer() };
  const session = await make("bookmark ", answers);
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.move", { to: "next" });
  session.run("bookmark.rename", undefined, { param: "title" });
  session.edit("Renamed");
  session.run("cmdline.submit", undefined);
  answers.bookmarks = answer([ROWS[0]!, { ...ROWS[1]!, title: "Renamed" }, ROWS[2]!]);
  await session.live.refresh(["bookmarks"]);
  await settled();
  assert.equal(highlighted_title(session), "Renamed");
});

test("a mark is dropped when its guid leaves the bookmarks, so a later x acts on the highlighted row", async () => {
  const answers = { bookmarks: answer() };
  const session = await make("bookmark ", answers);
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "toggle" });
  session.run("list.move", { to: "last" });
  answers.bookmarks = answer([ROWS[1]!, ROWS[2]!]);
  await session.live.refresh(["bookmarks"]);
  await settled();
  const effect = session.run("bookmark.remove", undefined, { param: "id" });
  assert.deepEqual(effect.kind === "run_verb" && effect.invocations.map((call) => call.args), [{ id: "guidodd00001" }]);
});

test("with nothing typed the list shows the 20 newest, and a typed word reaches every bookmark", async () => {
  const many = Array.from({ length: 30 }, (_, index) => ({ title: `Mark ${index}`, url: `https://m${index}.test/`, folders: [0], id: `guid${String(index).padStart(8, "0")}` }));
  const session = await make("bookmark ", { bookmarks: answer(many) });
  assert.equal(session.get_rows().length, 20);
  session.edit("bookmark Mark 2");
  assert.ok(session.get_rows().some((row) => row.name === "Mark 29"));
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "all" });
  const effect = session.run("bookmark.remove", undefined, { param: "id" });
  const calls = effect.kind === "run_verb" ? effect.invocations : [];
  assert.deepEqual(calls.length, session.get_rows().length);
  assert.ok(calls.some((call) => call.args?.id === "guid00000029"));
});
