// The picker a tab verb opens inside the line (`ga`, `wm`, `Wa`, `bA`, `c`): its rows come from the completion of the verb's param, and Enter runs `tab.act` on the ids the key press fixed.
import type { Peek } from "../../src/shared/completion/live.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_session } from "./session_with_list.ts";
import { create_completer } from "../../src/shared/completion/sources.ts";
import { create_live_source } from "../../src/shared/completion/live.ts";
import { create_word_lookup } from "../../src/shared/completion/word_lookup.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { check_args_shape } from "../../src/shared/registry/check_shape.ts";
import { parse_command_line } from "../../src/shared/registry/command_line.ts";
import { command_meta } from "../../src/shared/registry/commands_file.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import type { CompleteItemsAnswer, TabItem } from "../../src/shared/messages/content.ts";

const COMMANDS = registry.list().map(command_meta);
const lookup = create_word_lookup(COMMANDS, {});
const STORES = [
  { name: "default", cookie_store_id: "firefox-default" },
  { name: "Work", cookie_store_id: "firefox-container-1" },
];
const SOURCES = { search_engines: [], containers: STORES.map((store) => store.name) };
const TABS: TabItem[] = [
  { id: 11, number: 1, title: "Mail", url: "https://mail.test/" },
  { id: 12, number: 2, title: "Docs", url: "https://docs.test/" },
];
const ANSWERS: Record<string, CompleteItemsAnswer["items"]> = {
  windows: [{ number: 2, title: "Docs window", id: 20 }, { number: 3, title: "Mail window", id: 30 }],
  folders: [{ name: "Toolbar / Work", description: "" }, { name: "Other", description: "" }] as never,
  send_workspaces: [{ name: "reading list", description: "number 2" }, { name: "mail", description: "number 3" }],
};

async function make() {
  const pending: (() => void)[] = [];
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const live = create_live_source({
    ask: (kind) => new Promise((resolve) => void pending.push(() => resolve({ items: ANSWERS[kind] ?? [] } as CompleteItemsAnswer))),
    tabs: () => TABS,
    groups: () => [{ name: "Work", description: "" }, { name: "Play #2", description: "" }],
    all_tabs: () => TABS,
    on_ready: () => session.source_ready(),
  });
  const session = create_session({
    history: [],
    parse: (text) => parse_command_line(lookup, text, SOURCES),
    peek: ((kind) => (kind === "tabs" ? TABS : undefined)) as Peek,
    containers: STORES,
    complete: create_completer(lookup, COMMANDS, {}, SOURCES, "normal", live),
    precheck: (invocation) => {
      const command = lookup.find(invocation.id);
      const checked = command && check_args_shape(command, invocation.args, SOURCES);
      return checked && !checked.ok && checked.missing_param !== undefined ? checked.error : undefined;
    },
  });
  session.open("tab ");
  session.run("cmdline.next_completion", undefined);
  return { session, answer_all: async () => { pending.splice(0).forEach((resolve) => resolve()); await settle(); } };
}

const ask = (session: Awaited<ReturnType<typeof make>>["session"], action: string, param: string) => session.run("tab.act", { action }, { param });
const enter = (session: Awaited<ReturnType<typeof make>>["session"]) => session.run("cmdline.submit", undefined);
const names = (session: Awaited<ReturnType<typeof make>>["session"]) => session.get_rows().map((row) => row.name);
const args_of = (effect: ReturnType<ReturnType<typeof create_session>["run"]>) => (effect.kind === "run_verb" ? effect.invocations[0]!.args : undefined);
const accepted = (args: Record<string, unknown> | undefined) => check_args(registry.get("tab.act")!, args ?? {}, SOURCES);

test("the group picker lists the groups, ranks what is typed, and Enter on a row runs the verb with that group on the fixed ids", async () => {
  const { session } = await make();
  assert.equal(ask(session, "group", "group").kind, "render");
  assert.equal(session.get_prompt(), "group: ");
  assert.deepEqual(names(session), ["Work", "Play #2"]);
  session.edit("pl");
  assert.deepEqual(names(session), ["Play #2"]);
  session.run("cmdline.next_completion", undefined);
  const args = args_of(enter(session));
  assert.deepEqual(args, { action: "group", group: "Play #2", tabs: "11" });
  assert.equal(accepted(args).ok, true, "the group row's insert reads back as a group the command takes");
  assert.equal(session.get_prompt(), undefined);
});

test("Enter on typed text runs the verb with that text, a space and all", async () => {
  const { session } = await make();
  ask(session, "group", "group");
  session.edit("Read later");
  const args = args_of(enter(session));
  assert.deepEqual(args, { action: "group", group: "Read later", tabs: "11" });
  assert.equal(accepted(args).ok, true);
});

test("Enter on typed text with a quote and a backslash runs the verb with that exact text, and an empty line runs an empty value", async () => {
  const { session } = await make();
  ask(session, "group", "group");
  session.edit('Say "Hi" \\ there');
  assert.deepEqual(args_of(enter(session)), { action: "group", group: 'Say "Hi" \\ there', tabs: "11" });
  ask(session, "group", "group");
  assert.deepEqual(args_of(enter(session)), { action: "group", group: "", tabs: "11" });
});

test("each picker row kind runs a value that the command accepts: workspace, window, folder and container", async () => {
  for (const [action, param, row_name, expected] of [
    ["workspace", "workspace", "reading list", "reading list"],
    ["group_workspace", "workspace", "mail", "mail"],
    ["workspace_new", "workspace", "reading list", "reading list"],
    ["attach", "window", "3 Mail window", "3 Mail window"],
    ["bookmark", "folder", "Toolbar / Work", "Toolbar / Work"],
  ] as const) {
    const { session, answer_all } = await make();
    ask(session, action, param);
    await answer_all();
    const index = names(session).findIndex((name) => name === row_name);
    assert.ok(index >= 0, `${action}: ${names(session).join("|")}`);
    session.run("cmdline.next_completion", undefined);
    while (session.get_selected() !== index) session.run("cmdline.next_completion", undefined);
    const args = args_of(enter(session));
    assert.equal(args?.[param]?.toString().trim(), expected, action);
    assert.equal(accepted(args).ok, true, `${action}: ${JSON.stringify(args)}`);
    assert.equal(args?.tabs, "11");
  }
});

test("rows that are still on their way fill in when they land, and Enter then picks one", async () => {
  const { session, answer_all } = await make();
  ask(session, "attach", "window");
  assert.equal(session.get_hint(), "loading");
  assert.deepEqual(names(session), []);
  await answer_all();
  assert.equal(names(session).length, 2);
});

test("Escape in the picker goes back to the tab list with the selection and the highlight kept", async () => {
  const { session } = await make();
  session.run("list.select", { action: "toggle" });
  session.run("list.select", { action: "toggle" });
  const selection = [...session.get_marks()];
  const highlighted = session.get_rows()[session.get_selected()]?.tab?.id;
  ask(session, "group", "group");
  assert.equal(session.run("mode.escape", undefined).kind, "render");
  assert.equal(session.get_prompt(), undefined);
  assert.deepEqual([...session.get_marks()], selection);
  assert.equal(session.get_rows()[session.get_selected()]?.tab?.id, highlighted);
  assert.equal(session.get_text().startsWith("tab "), true);
});

test("a verb that gets no value still runs, and the command's own check refuses it with a note on the line", async () => {
  const { session } = await make();
  ask(session, "workspace", "workspace");
  const args = args_of(enter(session));
  assert.deepEqual(args, { action: "workspace", workspace: "", tabs: "11" });
  assert.equal(accepted(args).ok, false);
  assert.equal(session.get_prompt(), undefined);
});

test("the picker acts on the ids the key press fixed, whatever the tab model does next", async () => {
  const { session } = await make();
  session.run("list.select", { action: "toggle" });
  session.run("list.select", { action: "toggle" });
  ask(session, "group", "group");
  session.edit("Work");
  session.run("cmdline.next_completion", undefined);
  assert.equal(args_of(enter(session))?.tabs, "11 12");
});

test("while the picker is open the row verbs do nothing to tabs", async () => {
  const { session } = await make();
  ask(session, "group", "group");
  session.run("cmdline.next_completion", undefined);
  assert.deepEqual(session.run("list.select", { action: "toggle" }), { kind: "render" });
});

test("the container picker runs the container by name, which the command accepts", async () => {
  const { session } = await make();
  ask(session, "reopen", "container");
  assert.equal(session.get_prompt(), "container: ");
  assert.deepEqual(names(session), ["default", "Work"]);
  session.edit("wo");
  session.run("cmdline.next_completion", undefined);
  const args = args_of(enter(session));
  assert.deepEqual(args, { action: "reopen", container: "Work", tabs: "11" });
  assert.equal(accepted(args).ok, true);
  assert.equal(session.get_message(), undefined);
});
