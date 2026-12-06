import assert from "node:assert/strict";
import { test } from "node:test";
import type { SettingSource } from "../../../src/shared/completion/sources.ts";
import * as setting_completion from "../../../src/shared/setting_completion.ts";
import { create_completer } from "../../../src/shared/completion/sources.ts";
import { create_word_lookup } from "../../../src/shared/completion/word_lookup.ts";
import type { CommandMeta } from "../../../src/shared/command.ts";
import { COMMAND_ALIASES, COMMANDS, SOURCES, lookup } from "./fixtures.ts";

const SET: CommandMeta = { id: "settings.set", name: "set", label: "Set a setting", intent: "Change a setting.", params: [{ name: "name", type: "string", strict: true, values: ["which_key_border", "newtab_date"] }, { name: "value", type: "string", rest: true, main: true, optional: true, value_of: "name" }] };
const UNSET: CommandMeta = { id: "settings.unset", name: "unset", label: "Unset a setting", intent: "Drop a change.", params: [{ name: "name", type: "string", main: true, strict: true, values: ["all", "which_key_border"] }] };

const loaded: SettingSource = () => ({ ready: true, api: setting_completion });
const complete = create_completer(lookup, COMMANDS, COMMAND_ALIASES, SOURCES);
const names = (text: string) => complete(text, text.length).rows.map((row) => row.name);

test("an empty line lists every command, sorted by name", () => {
  assert.deepEqual(names(""), ["mode", "search", "tab", "tab.close", "tab.next", "window.new"]);
});

test("tab. lists the family with the family word, and tc finds tab.close first", () => {
  assert.deepEqual(names("tab."), ["tab", "tab.next", "tab.close"]);
  assert.equal(names("tc")[0], "tab.close");
});

test("an alias and a configured alias find their command", () => {
  assert.equal(names("nw")[0], "window.new");
  assert.equal(names("tc")[0], "tab.close");
});

test("a command row has the first sentence, the flags and the subject", () => {
  const [row] = complete("tab.close", 9).rows;
  assert.equal(row?.description, "Close the tab, or the tabs around it.");
  assert.equal(row?.args, "--left --right");
  assert.equal(complete("tab", 3).rows.find((candidate) => candidate.name === "tab")?.args, "<title>");
  assert.equal(row?.insert, "tab.close ");
  assert.equal(complete("nw", 2).rows[0]?.insert, "window.new");
});

test("a dash lists the flags of the command with their descriptions and short forms", () => {
  const { rows, start, end } = complete("tab.close -", 11);
  assert.deepEqual(rows.map((row) => [row.name, row.description, row.insert]), [
    ["--left -l", "Close the tabs on the left.", "--left "],
    ["--right -r", "Close the tabs on the right.", "--right "],
  ]);
  assert.deepEqual([start, end], [10, 11]);
});

test("a valued flag inserts its equals sign and no space, and an enum value gets its own flag", () => {
  const rows = complete("search -", 8).rows;
  assert.deepEqual(rows.map((row) => row.insert), ["--tab ", "--container="]);
  assert.deepEqual(rows.map((row) => row.name), ["--tab -t", "--container= -c="]);
});

test("a flag value lists the containers, and a static value lists with its label", () => {
  assert.deepEqual(names("search -c="), ["Work", "Home"]);
  assert.deepEqual(complete("search --container=Wo", 21).rows.map((row) => row.name), ["Work"]);
  const [ignore] = complete("mode ", 5).rows;
  assert.deepEqual([ignore?.name, ignore?.description], ["ignore", "Pass every key to the page"]);
});

test("after -- only subject candidates show, and free text offers nothing", () => {
  assert.deepEqual(names("mode -- "), ["ignore", "normal"]);
  assert.deepEqual(names("search -- "), []);
  assert.equal(complete("search -- ", 10).listing, false);
});

test("a second subject word offers no value", () => {
  assert.deepEqual(names("mode ignore "), []);
});

test("an unknown flag lists nothing and says so by listing without rows", () => {
  const unknown = complete("tab.close -x", 12);
  assert.deepEqual([unknown.rows.length, unknown.listing], [0, true]);
});

test("a quoted word offers nothing", () => {
  assert.equal(complete('tab.close "-', 12).listing, false);
});

test("the note usage of a typed command is its usage line", () => {
  assert.match(complete("tab.close ", 10).usage ?? "", /^tab\.close /);
});

test("a value with a space or a quote goes in double quotes", () => {
  const spaced = create_completer(lookup, COMMANDS, COMMAND_ALIASES, { ...SOURCES, containers: ["My Work", 'a"b', "Home"] });
  assert.deepEqual(spaced("search -c=", 10).rows.map((row) => row.insert), ['"My Work" ', '"a\\"b" ', "Home "]);
});

test("a typed short flag finds its row first and is no mismatch", () => {
  const found = complete("tab.close -l", 12);
  assert.equal(found.rows[0]?.name, "--left -l");
  assert.equal(found.listing && found.rows.length > 0, true);
  assert.equal(complete("tab.close -r", 12).rows[0]?.name, "--right -r");
  assert.equal(complete("search -t", 9).rows[0]?.name, "--tab -t");
  assert.equal(complete("search -c", 9).rows[0]?.name, "--container= -c=");
});

test("set offers the setting names, then the values the setting lists", () => {
  const complete_set = create_completer(
    create_word_lookup([...COMMANDS, SET, UNSET], {}),
    [...COMMANDS, SET, UNSET],
    {},
    SOURCES,
    "normal",
    undefined,
    [],
    undefined,
    [],
    undefined,
    loaded,
  );
  const rows = (text: string) => complete_set(text, text.length).rows.map((row) => row.name);
  assert.ok(rows("set ").includes("which_key_border"));
  assert.deepEqual(rows("set which_key_b"), ["which_key_border"]);
  assert.equal(complete_set("set which_key_border ", 21).rows.length, 4);
  assert.deepEqual(rows("set which_key_border ro"), ["round"]);
  assert.deepEqual(rows("set newtab_date "), ["true", "false"]);
  assert.deepEqual(rows("set hint_letters "), []);
  assert.deepEqual(rows("set which_key_border round "), []);
  assert.deepEqual(rows("set open_completion history "), ["bookmarks"]);
  assert.deepEqual(rows("set open_completion \"history\" "), ["bookmarks"]);
  assert.deepEqual(rows("set open_completion history bookmarks "), []);
  assert.deepEqual(rows("set open_completion "), ["bookmarks", "history"]);
  assert.deepEqual(complete_set("set open_completion  history", 20).rows.map((row) => row.name), ["bookmarks"]);
  assert.deepEqual(rows("set open_completion \"history bookmarks\" "), []);
  assert.ok(rows("set theme ").includes("oasis_moonlight"));
  assert.ok(!rows("set ").includes("search_prefixes"));
  const with_themes = create_completer(create_word_lookup([...COMMANDS, SET, UNSET], {}), [...COMMANDS, SET, UNSET], {}, SOURCES, "normal", undefined, ["my_dusk"], undefined, [], undefined, loaded);
  const theme_rows = with_themes("set theme ", 10).rows.map((row) => row.name);
  assert.ok(theme_rows.includes("my_dusk"), "an imported or file theme is offered");
  assert.ok(theme_rows.includes("oasis_moonlight"), "the built-in names stay");
  assert.ok(!with_themes("set which_key_border ", 21).rows.some((row) => row.name === "my_dusk"), "other settings do not list themes");
  assert.ok(rows("unset ").includes("all"));
  assert.deepEqual(rows("unset which_key_border "), []);
});

test("set font_family and font_family_mono offer the installed fonts, quoted when they hold a space", () => {
  const with_fonts = create_completer(create_word_lookup([...COMMANDS, SET, UNSET], {}), [...COMMANDS, SET, UNSET], {}, SOURCES, "normal", undefined, [], undefined, ["Fira Code", "Hack"], undefined, loaded);
  const names = (text: string) => with_fonts(text, text.length).rows.map((row) => row.name);
  assert.deepEqual(names("set font_family "), ["Fira Code", "Hack"]);
  assert.deepEqual(names("set font_family_mono ha"), ["Hack"]);
  assert.equal(with_fonts("set font_family fi", 18).rows[0]?.insert, '"Fira Code" ');
  assert.deepEqual(names("set font_scale "), []);
  assert.deepEqual(names("set theme ").includes("Hack"), false);
  const without = create_completer(create_word_lookup([...COMMANDS, SET, UNSET], {}), [...COMMANDS, SET, UNSET], {}, SOURCES, "normal", undefined, [], undefined, [], undefined, loaded);
  assert.deepEqual(without("set font_family ", 16).rows, []);
});

const WHOLE_TEXT_COMMANDS: CommandMeta[] = [
  { id: "help.open", name: "help", label: "Help", intent: "Help.", params: [{ name: "name", type: "string", rest: true, main: true, default: "", values: ["Quick Start", "Commands"] }] },
  { id: "tab.switch", name: "tab", label: "Switch tab", intent: "Switch tab.", params: [{ name: "tab", type: "string", rest: true, main: true, values: { from: "tabs" } }] },
  { id: "bookmark.open", name: "bookmark", label: "Open bookmark", intent: "Open bookmark.", params: [{ name: "bookmark", type: "string", rest: true, main: true, values: { from: "bookmarks" } }] },
  { id: "tab.attach", label: "Attach tab", intent: "Attach tab.", params: [{ name: "window", type: "string", rest: true, main: true, default: "", values: { from: "windows" } }] },
  { id: "tab.act", label: "Act on tabs", intent: "Act on tabs.", params: [{ name: "window", type: "string", default: "", values: { from: "windows" } }] },
  ...COMMANDS.filter((command) => command.id === "open.search"),
  SET,
];
const LIVE_ITEMS = {
  tabs: [{ number: 1, title: "Mail", url: "https://mail.test/" }, { number: 2, title: "Some Page Title", url: "https://p.test/" }],
  bookmarks: { rows: [{ title: "Arch Wiki Home", url: "https://wiki.test/", folders: [0] }, { title: "Other", url: "https://o.test/", folders: [] }], folders: ["Toolbar"] },
  windows: [{ number: 1, title: "Work Window" }, { number: 2, title: "Home" }],
};
const whole_text = create_completer(
  create_word_lookup(WHOLE_TEXT_COMMANDS, {}),
  WHOLE_TEXT_COMMANDS,
  {},
  SOURCES,
  "normal",
  { read: (kind) => ({ loading: false, items: (LIVE_ITEMS[kind as keyof typeof LIVE_ITEMS] ?? []) as never }) },
  [],
  undefined,
  [],
  undefined,
  loaded,
);
const picks = (text: string) => whole_text(text, text.length).rows.map((row) => row.insert);

test("a help name with several words completes on all of them", () => {
  assert.deepEqual(picks("help Quick S"), ['"Quick Start" ']);
  assert.deepEqual(picks("help Quick Start "), ['"Quick Start" ']);
  const found = whole_text("help Quick S", 12);
  assert.deepEqual([found.start, found.end], [5, 12]);
});

test("a tab title with several words completes on all of them", () => {
  assert.deepEqual(picks("tab Some Page T"), ["2 Some Page Title "]);
  assert.deepEqual(picks("tab 2 Some P"), ["2 Some Page Title "]);
});

test("a bookmark title with several words completes on all of them", () => {
  assert.deepEqual(picks("bookmark Arch Wiki H"), ["https://wiki.test/ "]);
});

test("a window title with several words completes on all of them", () => {
  assert.deepEqual(picks("tab.attach Work Win"), ["1 Work Window "]);
});

test("a flag value in the double quote a prompt opens completes on all its words, and the pick replaces the quote", () => {
  assert.deepEqual(picks('tab.act --window="Work Win'), ['"1 Work Window" ']);
  assert.deepEqual(picks('tab.act --window="'), ['"1 Work Window" ', '"2 Home" ']);
  const found = whole_text('tab.act --window="Work Win', 26);
  assert.deepEqual([found.start, found.end], [17, 26]);
});

test("a window picked as a flag value goes in quoted whole, because the value ends at a space", () => {
  assert.deepEqual(picks("tab.act --window=Work"), ['"1 Work Window" ']);
  assert.deepEqual(picks("tab.act --window=Ho"), ['"2 Home" ']);
});

test("search and set keep one word per position", () => {
  assert.deepEqual(picks("search duck two words"), []);
  assert.deepEqual(picks("set which_key_border round "), []);
  assert.deepEqual(picks("set open_completion history "), ["bookmarks "]);
});

test("the line right after a quoted pick still lists the picked row", () => {
  assert.deepEqual(picks('help "Quick Start" '), ['"Quick Start" ']);
  assert.deepEqual(picks('help "Quick" S'), ['"Quick Start" ']);
});

test("a mid-line caret in a whole-text subject ranks the words before it and replaces to the end", () => {
  const text = "tab Some Page T --x";
  const found = whole_text(text, 15);
  assert.deepEqual(found.rows.map((row) => row.insert), ["2 Some Page Title "]);
  assert.deepEqual([found.start, found.end], [4, text.length]);
  const foo = whole_text("tab foo --x", 7);
  assert.deepEqual([foo.start, foo.end], [4, 11]);
});

const MEDIA: CommandMeta = {
  id: "media.act",
  name: "media",
  label: "Control media",
  intent: "Control the media.",
  params: [
    { name: "action", type: "string", values: ["play_pause", "speed", "quality"], strict: true },
    { name: "value", type: "string", main: true, when: { action: ["speed"] } },
  ],
};
const media_complete = create_completer(create_word_lookup([...COMMANDS, MEDIA], {}), [...COMMANDS, MEDIA], {}, SOURCES);
const media_names = (text: string) => media_complete(text, text.length).rows.map((row) => row.name);

test("the first word of a command with a fixed-list positional param lists the values", () => {
  assert.deepEqual(media_names("media "), ["play_pause", "speed", "quality"]);
  assert.deepEqual(media_names("media sp"), ["speed"]);
  assert.deepEqual(media_complete("media ", 6).rows.map((row) => row.description), ["", "", ""]);
});

test("the word after the action offers no action values", () => {
  assert.deepEqual(media_names("media speed "), []);
});

test("the command list ranks tg as tag first, above tab.goto", () => {
  const commands: CommandMeta[] = [{ id: "tab.goto", label: "Go to tab", intent: "Go to a tab." }, { id: "tag", label: "Tag", intent: "Tag the page." }];
  const complete_tags = create_completer(create_word_lookup(commands, {}), commands, {}, {});
  assert.equal(complete_tags("tg", 2).rows[0]?.name, "tag");
});

test("a flag value row of the current container is a current row, matched by name", () => {
  const marked = create_completer(lookup, COMMANDS, COMMAND_ALIASES, SOURCES, "normal", undefined, [], undefined, [], "Home");
  assert.deepEqual(marked("search -c=", 10).rows.map((row) => [row.name, row.current === true]), [["Work", false], ["Home", true]]);
  assert.equal(marked("mode ", 5).rows.some((row) => row.current), false);
  assert.equal(complete("search -c=", 10).rows.some((row) => row.current), false);
});

test("a setting completion whose rows are not in yet is loading, and one whose load failed lists nothing", () => {
  const lookup_set = create_word_lookup([...COMMANDS, SET, UNSET], {});
  const waiting = (failed: boolean) => create_completer(lookup_set, [...COMMANDS, SET, UNSET], {}, SOURCES, "normal", undefined, [], undefined, [], undefined, () => ({ ready: false, failed }));
  assert.deepEqual([waiting(false)("set ", 4).loading, waiting(false)("set ", 4).rows], [true, []]);
  const failed = waiting(true)("set ", 4);
  assert.deepEqual([failed.loading, failed.rows], [undefined, []]);
});

test("a command that takes no setting never asks for the rows", () => {
  let asked = 0;
  const counting = create_completer(lookup, COMMANDS, COMMAND_ALIASES, SOURCES, "normal", undefined, [], undefined, [], undefined, () => (asked++, { ready: false, failed: false }));
  counting("tab.close ", 10);
  assert.equal(asked, 0);
});
