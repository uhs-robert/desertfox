import assert from "node:assert/strict";
import { test } from "node:test";
import { SURFACE_NEVER_COMMANDS } from "../../src/background/surfaces.ts";
import { create_router, JUMP_READ_TIMEOUT_MS } from "../../src/background/router.ts";
import { make_fake } from "./fakes.ts";
import "../../src/background/command_modules.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { registry } from "../../src/shared/registry/builtin.ts";

test("a background command runs with checked args and the count rule", async () => {
  const seen: unknown[] = [];
  const { deps } = make_fake({
    "tab.close": {
      label: "Close Tab",
      intent: "x",
      params: [{ name: "focus", type: "enum", values: ["right", "left"], default: "right" }],
      runs_in: "background",
      count: "repeat",
      run: (ctx, args) => void seen.push([ctx.tab_id, args]),
    },
  });
  const response = await create_router(deps).run({ invocations: [{ id: "tab.close", count: 2 }], mode: "normal" });
  assert.deepEqual(response, { ok: true });
  assert.deepEqual(seen, [[7, { focus: "right" }], [7, { focus: "right" }]]);
});

test("a request from a page marks the context of every step and every repeat, and other requests do not", async () => {
  const seen: unknown[] = [];
  const { deps } = make_fake({
    "tab.close": { label: "Close", intent: "x", runs_in: "background", count: "repeat", run: (ctx) => void seen.push(ctx.from_page) },
  });
  const router = create_router(deps);
  await router.run({ invocations: [{ id: "tab.close", count: 2 }, { id: "tab.close" }], mode: "normal", from_page: true });
  assert.deepEqual(seen, [true, true, true]);
  seen.length = 0;
  await router.run({ invocations: [{ id: "tab.close" }], mode: "normal" });
  assert.deepEqual(seen, [undefined]);
});

test("context sources are filled", async () => {
  const seen: unknown[] = [];
  const { deps } = make_fake({
    "open.go": {
      label: "Go",
      intent: "x",
      params: [
        { name: "query", type: "string", default: { from: "selection" } },
        { name: "page", type: "string", default: { from: "current_url" } },
      ],
      runs_in: "background",
      run: (_ctx, args) => void seen.push(args),
    },
  });
  await create_router(deps).run({ invocations: [{ id: "open.go" }], mode: "normal" });
  assert.deepEqual(seen, [{ query: "chosen text", page: "https://example.org/" }]);
});

test("an empty selection in a default opens the command line with the param left open", async () => {
  const { deps, log } = make_fake(
    { "open.go": { label: "Go", intent: "x", name: "go", params: [{ name: "q", type: "string", main: true, default: { from: "selection" } }], runs_in: "background", run: () => assert.fail() } },
    { ask_selection: async () => "" },
  );
  const response = await create_router(deps).run({ invocations: [{ id: "open.go" }], mode: "normal", may_prompt: true });
  assert.deepEqual(response, { ok: true });
  assert.deepEqual(log, ["cmdline 7 0 go "]);
});

test("a prefilled query that starts with an engine name keeps its -- guard", async () => {
  const commands = {
    "open.find": {
      label: "Find",
      intent: "x",
      name: "find",
      params: [
        { name: "engine", type: "enum", values: { from: "search_engines" }, default: "" },
        { name: "query", type: "string", main: true, default: { from: "selection" } },
      ],
      runs_in: "background",
      run: () => assert.fail(),
    },
  } as const;
  const { deps, log } = make_fake(commands, { ask_selection: async () => "arch linux" });
  const binding = { id: "open.find", prompt: { param: "query", prefill: { from: "selection" } as const } };
  await create_router(deps).run({ invocations: [binding], mode: "normal", may_prompt: true });
  assert.deepEqual(log, ["cmdline 7 0 find -- arch linux"]);
});

test("an empty selection in an explicit @selection arg opens the line, a full one runs", async () => {
  const seen: unknown[] = [];
  const commands = { "site.find": { label: "Find", intent: "x", name: "find", params: [{ name: "query", type: "string", rest: true, main: true }, { name: "where", type: "string", default: "here" }], runs_in: "background", run: (_ctx: unknown, args: unknown) => void seen.push(args) } } as const;
  const empty = make_fake(commands, { ask_selection: async () => "" });
  const key = { id: "site.find", args: { query: { from: "selection" }, where: "tab" } };
  assert.deepEqual(await create_router(empty.deps).run({ invocations: [key], mode: "normal", may_prompt: true }), { ok: true });
  assert.deepEqual(empty.log, ["cmdline 7 0 find --where=tab "]);
  const full = make_fake(commands);
  await create_router(full.deps).run({ invocations: [key], mode: "normal", may_prompt: true });
  assert.deepEqual(seen, [{ query: "chosen text", where: "tab" }]);
  assert.deepEqual(full.log, []);
});

test("a missing required param without a prompt is refused, an explicit prompt opens the command line", async () => {
  const { deps, log } = make_fake({
    "open.url": { label: "Open", intent: "x", name: "open", params: [{ name: "url", type: "string" }], runs_in: "background", run: () => assert.fail() },
  });
  const refused = await create_router(deps).run({ invocations: [{ id: "open.url" }], mode: "normal", may_prompt: true });
  assert.equal(refused.ok, false);
  assert.match(log[0]!, /^refuse 7 .*url/);
  assert.equal(log.length, 1);
  assert.deepEqual(await create_router(deps).run({ invocations: [{ id: "open.url", prompt: { param: "url" } }], mode: "normal", may_prompt: true }), { ok: true });
  assert.deepEqual(log.slice(1), ['cmdline 7 0 open --url="']);
});

test("a prompt of an empty string flag opens it in a double quote, and an enum flag or a filled one opens bare", async () => {
  const { deps, log } = make_fake({
    "tab.act": { label: "Act", intent: "x", name: "act", params: [{ name: "group", type: "string", default: "" }, { name: "color", type: "enum", values: ["red", "blue"], default: "red" }], runs_in: "background", run: () => assert.fail() },
  });
  for (const prompt of [{ param: "group" }, { param: "color" }, { param: "group", prefill: { from: "current_url" } as const }]) await create_router(deps).run({ invocations: [{ id: "tab.act", prompt }], mode: "normal", may_prompt: true });
  assert.deepEqual(log, ['cmdline 7 0 act --group="', "cmdline 7 0 act --color=", "cmdline 7 0 act --group=https://example.org/"]);
});

test("a prompt opens the line with the prefill resolved now, and runs nothing", async () => {
  const { deps, log } = make_fake({
    "open.url": { label: "Open", intent: "x", name: "open", params: [{ name: "url", type: "string" }, { name: "where", type: "string", default: "here" }], runs_in: "background", run: () => assert.fail() },
  });
  const binding = { id: "open.url", args: { where: "tab" }, prompt: { param: "url", prefill: { from: "current_url" } as const } };
  await create_router(deps).run({ invocations: [binding], mode: "normal", may_prompt: true });
  const bare = { id: "open.url", prompt: { param: "url" } };
  await create_router(deps).run({ invocations: [bare], mode: "normal", may_prompt: true });
  assert.deepEqual(log, ["cmdline 7 0 open --url=https://example.org/ --where=tab", 'cmdline 7 0 open --url="']);
});

test("a prompt with an empty selection prefills empty, and a count is dropped", async () => {
  const { deps, log } = make_fake(
    { "open.go": { label: "Go", intent: "x", name: "go", params: [{ name: "q", type: "string", main: true }], runs_in: "background", count: "repeat", run: () => assert.fail() } },
    { ask_selection: async () => "" },
  );
  await create_router(deps).run({ invocations: [{ id: "open.go", count: 3, prompt: { param: "q", prefill: { from: "selection" } } }], mode: "normal", may_prompt: true });
  assert.deepEqual(log, ["cmdline 7 0 go "]);
});

test("a line's text is another add-on's by the request, whatever the tab shows by now, or by the tab the text was read in", async () => {
  const opened: unknown[] = [];
  const line = async (request_from_addon: boolean, url: string) => {
    const { deps } = make_fake({ "open.url": { label: "Open", intent: "x", name: "open", params: [{ name: "url", type: "string" }], runs_in: "background", run: () => undefined } }, {
      open_cmdline: async (_tab_id, _frame_id, _text, from_addon) => void opened.push(from_addon),
      get_tab: async (tab_id) => ({ tab_id, window_id: 1, url }),
    });
    await create_router(deps).run({ invocations: [{ id: "open.url", prompt: { param: "url" } }], mode: "normal", may_prompt: true, sender_tab_id: 7, ...(request_from_addon && { from_addon: true }) });
  };
  await line(true, "https://example.org/");
  await line(false, "moz-extension://vault/list.html");
  await line(false, "https://example.org/");
  assert.deepEqual(opened, [true, true, false]);
});

test("opening the line on a tab with no content script refuses", async () => {
  const { deps, log } = make_fake(
    { "open.url": { label: "Open", intent: "x", name: "open", params: [{ name: "url", type: "string" }], runs_in: "background", run: () => assert.fail() } },
    { has_content_script: async () => false, open_cmdline: async () => { throw new Error("no receiver"); } },
  );
  const response = await create_router(deps).run({ invocations: [{ id: "open.url", prompt: { param: "url" } }], mode: "normal", may_prompt: true });
  assert.equal(response.ok, false);
  assert.deepEqual(log, ["refuse 7 Open needs a page DesertFox runs on"]);
});

test("a need for page code asks the frame the key came from", async () => {
  const asked: number[] = [];
  const { deps, log } = make_fake(
    { "a.b": { label: "AB", intent: "x", params: [], runs_in: "background", needs: ["content"], run: () => {} } },
    { has_content_script: async (_id, frame_id = 0) => (asked.push(frame_id), frame_id === 3) },
  );
  await create_router(deps).run({ invocations: [{ id: "a.b" }], mode: "normal", sender_tab_id: 7, frame_id: 3 });
  assert.deepEqual(asked, [3]);
  assert.deepEqual(log.filter((line) => line.startsWith("refuse")), []);
});

test("a bad arg, an unknown id and an unmet need refuse", async () => {
  const { deps, log } = make_fake(
    {
      "a.b": { label: "AB", intent: "x", params: [{ name: "n", type: "int", default: 1 }], runs_in: "background", needs: ["content"], run: () => {} },
    },
    { has_content_script: async (id) => id !== 7 },
  );
  const router = create_router(deps);
  await router.run({ invocations: [{ id: "a.b" }], mode: "normal", may_prompt: true });
  await router.run({ invocations: [{ id: "nope.nope" }], mode: "normal", may_prompt: true });
  assert.match(log[0]!, /needs a page DesertFox runs on/);
  assert.match(log[1]!, /unknown command/);
});

test("a content command goes to the tab with count repeated", async () => {
  const { deps, log } = make_fake({
    "scroll.lines": {
      label: "Scroll",
      intent: "x",
      params: [{ name: "lines", type: "int", default: 1 }],
      runs_in: "content",
      count: "repeat",
    },
  });
  await create_router(deps).run({ invocations: [{ id: "scroll.lines", count: 2 }], mode: "normal", may_prompt: true });
  const one = { id: "scroll.lines", args: { lines: 1 } };
  assert.deepEqual(log, [`send 7 ${JSON.stringify({ type: "run_in_content", invocations: [one, one] })}`]);
});

test("a content command that counts itself gets one invocation with the count in its args, and none at 1", async () => {
  const other = { label: "Next", intent: "x", runs_in: "content" as const, bundle: "caret" as const, count: "repeat" as const };
  const { deps, log } = make_fake({ "find.next": { ...other, counts_itself: true }, "find.other": other });
  const router = create_router(deps);
  await router.run({ invocations: [{ id: "find.next", count: 3 }], mode: "normal", may_prompt: true });
  await router.run({ invocations: [{ id: "find.next", count: 1 }], mode: "normal", may_prompt: true });
  await router.run({ invocations: [{ id: "find.next" }], mode: "normal", may_prompt: true });
  await router.run({ invocations: [{ id: "find.other", count: 2 }], mode: "normal", may_prompt: true });
  const sent = (invocations: unknown[]) => `send 7 ${JSON.stringify({ type: "run_in_content", invocations })}`;
  const plain = { id: "find.next", args: {}, bundle: "caret" };
  assert.deepEqual(log, [
    sent([{ ...plain, args: { count: 3 } }]),
    sent([plain]),
    sent([plain]),
    sent([{ id: "find.other", args: {}, bundle: "caret" }, { id: "find.other", args: {}, bundle: "caret" }]),
  ]);
});

test("a macro replay's content step runs as a held key's repeat, so a scroll jumps", async () => {
  const { deps, log } = make_fake({ "scroll.to": { label: "Scroll", intent: "x", runs_in: "content" } });
  await create_router(deps).run({ invocations: [{ id: "scroll.to" }], mode: "normal", instant: true });
  assert.deepEqual(log, [`send 7 ${JSON.stringify({ type: "run_in_content", invocations: [{ id: "scroll.to", args: {} }], repeat: true })}`]);
});

test("a macro replay's Escape is a press of its own, because a held Escape ends nothing in a vim session", async () => {
  const { deps, log } = make_fake({ "mode.escape": { label: "Escape", intent: "x", runs_in: "content" } });
  await create_router(deps).run({ invocations: [{ id: "mode.escape" }], mode: "vim", instant: true });
  assert.deepEqual(log, [`send 7 ${JSON.stringify({ type: "run_in_content", invocations: [{ id: "mode.escape", args: {} }] })}`]);
});

test("an item action and a sent key are told of a held key's repeat, and a macro replay's step is a press", async () => {
  for (const id of ["page.item_action", "page.send_key"]) {
    for (const [request, told] of [[{ instant: true }, {}], [{}, {}], [{ repeat: true as const }, { repeat: true }]] as const) {
      const { deps, log } = make_fake({ [id]: { label: "Act", intent: "x", runs_in: "content" } });
      await create_router(deps).run({ invocations: [{ id }], mode: "item", ...request });
      assert.deepEqual(log, [`send 7 ${JSON.stringify({ type: "run_in_content", invocations: [{ id, args: {} }], ...told })}`]);
    }
  }
});

test("a content command into a tab without a script refuses and stops the chain", async () => {
  const { deps, log } = make_fake(
    {
      "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content" },
      "a.b": { label: "AB", intent: "x", runs_in: "background", run: () => assert.fail() },
    },
    { send_to_tab: async () => Promise.reject(new Error("no receiver")) },
  );
  const response = await create_router(deps).run({ invocations: [{ id: "scroll.lines" }, { id: "a.b" }], mode: "normal", may_prompt: true });
  assert.equal(response.ok, false);
  assert.equal(log.length, 1);
});

test("a throwing handler refuses with its message", async () => {
  const { deps, log } = make_fake({
    "a.b": { label: "AB", intent: "x", runs_in: "background", run: () => { throw new Error("boom"); } },
  });
  await create_router(deps).run({ invocations: [{ id: "a.b" }], mode: "normal", may_prompt: true });
  assert.deepEqual(log, ["refuse 7 boom"]);
});

test("a background run that answers cancelled ends its count, and the steps after it still run", async () => {
  const ran: string[] = [];
  const { deps } = make_fake({
    "tab.close": { label: "Close", intent: "x", runs_in: "background", count: "repeat", run: () => (ran.push("close"), ran.length === 2 ? { ok: true, cancelled: true } : undefined) },
    "tab.next": { label: "Next", intent: "x", runs_in: "background", run: () => void ran.push("next") },
  });
  assert.deepEqual(await create_router(deps).run({ invocations: [{ id: "tab.close", count: 5 }, { id: "tab.next" }], mode: "normal" }), { ok: true });
  assert.deepEqual(ran, ["close", "close", "next"]);
});

test("a command that counts itself runs once with the count, and with no count in its context when there is none", async () => {
  const seen: (number | undefined)[] = [];
  let reads = 0;
  const { deps } = make_fake(
    { "tab.next": { label: "Next", intent: "x", runs_in: "background", count: "repeat", counts_itself: true, run: (ctx) => void seen.push(ctx.count) } },
    { active_tab: async () => (reads++, { tab_id: 1, window_id: 1, url: undefined }) },
  );
  const router = create_router(deps);
  await router.run({ invocations: [{ id: "tab.next", count: 4 }], mode: "normal", may_prompt: true });
  await router.run({ invocations: [{ id: "tab.next" }], mode: "normal", may_prompt: true });
  await router.run({ invocations: [{ id: "tab.next", count: 1 }], mode: "normal", may_prompt: true });
  assert.deepEqual(seen, [4, undefined, undefined]);
});

test("a command that counts itself ends like the loop: a refusal refuses, a cancel is done", async () => {
  const { deps, log } = make_fake({ "a.b": { label: "AB", intent: "x", runs_in: "background", count: "repeat", counts_itself: true, run: () => { throw new Error("boom"); } } });
  await create_router(deps).run({ invocations: [{ id: "a.b", count: 3 }], mode: "normal", may_prompt: true });
  assert.deepEqual(log, ["refuse 7 boom"]);
  const cancelled = make_fake({ "a.b": { label: "AB", intent: "x", runs_in: "background", count: "repeat", counts_itself: true, run: () => ({ ok: true, cancelled: true }) } });
  assert.deepEqual(await create_router(cancelled.deps).run({ invocations: [{ id: "a.b", count: 3 }], mode: "normal" }), { ok: true });
});

test("the active tab is read again for each repeat and each invocation", async () => {
  let active = 1;
  const seen: number[] = [];
  const { deps } = make_fake(
    {
      "tab.next": { label: "Next", intent: "x", runs_in: "background", count: "repeat", run: (ctx) => void (seen.push(ctx.tab_id!), active++) },
    },
    { active_tab: async () => ({ tab_id: active, window_id: 1, url: undefined }) },
  );
  await create_router(deps).run({ invocations: [{ id: "tab.next", count: 2 }, { id: "tab.next" }], mode: "normal", may_prompt: true });
  assert.deepEqual(seen, [1, 2, 3]);
});

test("content runs and the command line open go to the sender frame, or frame 0", async () => {
  const frames: (number | undefined)[] = [];
  const { deps } = make_fake(
    {
      "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content" },
      "open.url": { label: "Open", intent: "x", params: [{ name: "url", type: "string" }], runs_in: "background", run: () => {} },
    },
    {
      send_to_tab: async (_tab, _message, frame_id) => void frames.push(frame_id),
      show_refusal: async (_tab, _refusal, frame_id) => void frames.push(frame_id),
      open_cmdline: async (_tab, frame_id) => void frames.push(frame_id),
    },
  );
  const router = create_router(deps);
  await router.run({ invocations: [{ id: "scroll.lines" }, { id: "open.url" }], mode: "normal", sender_tab_id: 7, frame_id: 3 });
  await router.run({ invocations: [{ id: "scroll.lines" }], mode: "normal", may_prompt: true });
  assert.deepEqual(frames, [3, 3, 0]);
});

test("a prompt binding opens the line even when no param is missing", async () => {
  const { deps, log } = make_fake({
    "bookmark.add": {
      label: "Add Bookmark",
      intent: "x",
      params: [{ name: "url", type: "string", default: { from: "current_url" } }],
      runs_in: "background",
      run: () => assert.fail(),
    },
  });
  const response = await create_router(deps).run({
    invocations: [{ id: "bookmark.add", prompt: { param: "url", prefill: { from: "current_url" } } }],
    mode: "normal",
    may_prompt: true,
  });
  assert.deepEqual(response, { ok: true });
  assert.deepEqual(log, ["cmdline 7 0 bookmark.add --url=https://example.org/"]);
});

test("get_selection goes to the sender frame", async () => {
  const asked: [number, number][] = [];
  const { deps } = make_fake(
    { "open.go": { label: "Go", intent: "x", params: [{ name: "q", type: "string", default: { from: "selection" } }], runs_in: "background", run: () => {} } },
    { ask_selection: async (tab_id, frame_id) => (asked.push([tab_id, frame_id]), "text") },
  );
  await create_router(deps).run({ invocations: [{ id: "open.go" }], mode: "normal", sender_tab_id: 7, frame_id: 3 });
  assert.deepEqual(asked, [[7, 3]]);
});

test("a sender frame is not used when the sender tab is gone and the active tab takes over", async () => {
  const sent: [number, number | undefined][] = [];
  const { deps } = make_fake(
    { "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content" } },
    { get_tab: async () => undefined, send_to_tab: async (tab_id, _message, frame_id) => void sent.push([tab_id, frame_id]) },
  );
  await create_router(deps).run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 99, frame_id: 3 });
  assert.deepEqual(sent, [[7, 0]]);
});

test("a live sender tab keeps its frame while another tab is active", async () => {
  const sent: [number, number | undefined][] = [];
  const { deps } = make_fake(
    { "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content" } },
    { send_to_tab: async (tab_id, _message, frame_id) => void sent.push([tab_id, frame_id]) },
  );
  await create_router(deps).run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 99, frame_id: 3 });
  assert.deepEqual(sent, [[99, 3]]);
});

test("a tab switch before step 0 does not move a leading content step or a leading background step", async () => {
  const sent: [number, number | undefined][] = [];
  const closed: (number | undefined)[] = [];
  const commands = {
    "hint.run": { label: "Hint", intent: "x", runs_in: "content" as const },
    "tab.close": { label: "Close", intent: "x", runs_in: "background" as const, run: (ctx: { tab_id: number | undefined }) => void closed.push(ctx.tab_id) },
  };
  const { deps } = make_fake(commands, {
    active_tab: async () => ({ tab_id: 2, window_id: 1, url: undefined }),
    send_to_tab: async (tab_id, _message, frame_id) => void sent.push([tab_id, frame_id]),
  });
  const router = create_router(deps);
  await router.run({ invocations: [{ id: "hint.run" }], mode: "normal", sender_tab_id: 1, frame_id: 4 });
  await router.run({ invocations: [{ id: "tab.close" }], mode: "normal", sender_tab_id: 1, frame_id: 4 });
  assert.deepEqual(sent, [[1, 4]]);
  assert.deepEqual(closed, [1]);
});

test("a switch during a waiting step 0 sends step 1 to the tab that is active by then", async () => {
  let active = 1;
  const ran: (number | undefined)[] = [];
  const pick = pending_content();
  const { deps } = make_fake(
    {
      "hint.run": { label: "Hint", intent: "x", runs_in: "content" },
      "tab.next": { label: "Next", intent: "x", runs_in: "background", run: (ctx) => void ran.push(ctx.tab_id) },
    },
    { active_tab: async () => ({ tab_id: active, window_id: 1, url: undefined }), send_to_tab: pick.send_to_tab },
  );
  const running = create_router(deps).run({ invocations: [{ id: "hint.run" }, { id: "tab.next" }], mode: "normal", sender_tab_id: 1 });
  await turn();
  active = 2;
  pick.reply({ ok: true });
  await running;
  assert.deepEqual(ran, [2]);
});

test("a repeated step 0 pins only its first time, and a repeated background step follows the active tab", async () => {
  let active = 2;
  const seen: (number | undefined)[] = [];
  const { deps } = make_fake(
    { "tab.next": { label: "Next", intent: "x", runs_in: "background", count: "repeat", run: (ctx) => void (seen.push(ctx.tab_id), active++) } },
    { active_tab: async () => ({ tab_id: active, window_id: 1, url: undefined }) },
  );
  await create_router(deps).run({ invocations: [{ id: "tab.next", count: 3 }], mode: "normal", sender_tab_id: 1 });
  assert.deepEqual(seen, [1, 3, 4]);
});

test("a repeated content step sends every repeat in one message to the sender tab", async () => {
  const sent: [number, unknown][] = [];
  const { deps } = make_fake(
    { "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content", count: "repeat" } },
    { send_to_tab: async (tab_id, message) => void sent.push([tab_id, (message as { invocations: unknown[] }).invocations.length]) },
  );
  await create_router(deps).run({ invocations: [{ id: "scroll.lines", count: 3 }], mode: "normal", sender_tab_id: 1 });
  assert.deepEqual(sent, [[1, 3]]);
});

test("a sender tab that fails to look up falls back to the active tab without throwing", async () => {
  const sent: number[] = [];
  const { deps } = make_fake(
    { "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content" } },
    { get_tab: async () => { throw new Error("no tab"); }, send_to_tab: async (tab_id) => void sent.push(tab_id) },
  );
  assert.deepEqual(await create_router(deps).run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 99 }), { ok: true });
  assert.deepEqual(sent, [7]);
});

test("a sender frame that is gone after navigation refuses in the sender tab and does not throw", async () => {
  const log: string[] = [];
  const { deps } = make_fake(
    { "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content" } },
    { send_to_tab: async () => { throw new Error("no frame"); }, show_refusal: async (tab_id, refusal, frame_id) => void log.push(`refuse ${tab_id} ${frame_id} ${refusal.message}`) },
  );
  const response = await create_router(deps).run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 1, frame_id: 5 });
  assert.equal(response.ok, false);
  assert.deepEqual(log, ["refuse 1 5 Scroll needs a page DesertFox runs on"]);
});

test("the private flag comes from the sender tab, not the active tab", async () => {
  const commands = { "tab.close": { label: "Close", intent: "x", runs_in: "background" as const, repeatable: true, run: () => {} } };
  const { deps, slots } = make_fake(commands, {
    active_tab: async () => ({ tab_id: 2, window_id: 1, url: undefined, incognito: false }),
    get_tab: async (tab_id) => ({ tab_id, window_id: 1, url: undefined, incognito: true }),
  });
  await create_router(deps).run({ invocations: [{ id: "tab.close" }], mode: "normal", sender_tab_id: 1 });
  assert.equal(slots.private?.length, 1);
  assert.equal(slots.normal, undefined);
});

// get_tab answers once for the first read, then reports the sender tab as closed.
function closed_sender_refusal(sender_private: boolean, active_private: boolean) {
  const log: string[] = [];
  let answered = false;
  const { deps } = make_fake(
    { "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content" } },
    {
      active_tab: async () => ({ tab_id: 2, window_id: 1, url: undefined, incognito: active_private }),
      get_tab: async (tab_id) => {
        if (answered) return undefined;
        answered = true;
        return { tab_id, window_id: 1, url: undefined, incognito: sender_private };
      },
      send_to_tab: async () => { throw new Error("tab closed"); },
      show_refusal: async (tab_id, refusal) => void log.push(`refuse ${tab_id} ${refusal.message}`),
    },
  );
  return { log, run: () => create_router(deps).run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 1 }) };
}

test("a content failure with no message shows no refusal, and one with a message still does", async () => {
  for (const message of ["", "No match"]) {
    const log: string[] = [];
    const { deps } = make_fake({ "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content" } }, { send_to_tab: async () => ({ ok: false, message }), show_refusal: async (_tab_id, refusal) => void log.push(refusal.message) });
    assert.equal((await create_router(deps).run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 1 })).ok, false);
    assert.deepEqual(log, message ? [message] : []);
  }
});

test("a refusal for a private tab that closed mid-command is dropped when the active tab is normal", async () => {
  const { log, run } = closed_sender_refusal(true, false);
  assert.equal((await run()).ok, false);
  assert.deepEqual(log, []);
});

test("a refusal for a normal tab that closed mid-command is dropped when the active tab is private", async () => {
  const { log, run } = closed_sender_refusal(false, true);
  assert.equal((await run()).ok, false);
  assert.deepEqual(log, []);
});

test("a refusal for a tab that closed mid-command still shows on an active tab of the same privacy", async () => {
  for (const privacy of [true, false]) {
    const { log, run } = closed_sender_refusal(privacy, privacy);
    await run();
    assert.deepEqual(log, ["refuse 2 Scroll needs a page DesertFox runs on"]);
  }
});

test("a refusal at a later step still shows when an earlier step switched the active tab's privacy and the sender is open", async () => {
  const log: string[] = [];
  let active_private = false;
  const { deps } = make_fake(
    {
      "window.new": { label: "New", intent: "x", runs_in: "background" as const, run: () => { active_private = true; } },
      "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content" },
    },
    {
      active_tab: async () => ({ tab_id: 2, window_id: 1, url: undefined, incognito: active_private }),
      get_tab: async (tab_id) => ({ tab_id, window_id: 1, url: undefined, incognito: false }),
      send_to_tab: async () => { throw new Error("tab closed"); },
      show_refusal: async (tab_id, refusal) => void log.push(`refuse ${tab_id} ${refusal.message}`),
    },
  );
  const response = await create_router(deps).run({ invocations: [{ id: "window.new" }, { id: "scroll.lines" }], mode: "normal", sender_tab_id: 1 });
  assert.equal(response.ok, false);
  assert.deepEqual(log, ["refuse 2 Scroll needs a page DesertFox runs on"]);
});

test("two overlapping runs each keep their own sender tab", async () => {
  const sent: number[] = [];
  const releases: (() => void)[] = [];
  const { deps } = make_fake(
    { "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content" } },
    {
      // Every lookup of a run waits, so the runs interleave at each one.
      get_tab: (tab_id) => new Promise((resolve) => releases.push(() => resolve({ tab_id, window_id: 1, url: undefined }))),
      send_to_tab: async (tab_id) => void sent.push(tab_id),
    },
  );
  const router = create_router(deps);
  const first = router.run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 1 });
  const second = router.run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 2 });
  const settled = Promise.all([first, second]);
  for (let round = 0; round < 10; round++) {
    await turn();
    releases.splice(0).reverse().forEach((release) => release());
  }
  await settled;
  assert.deepEqual(sent.sort(), [1, 2]);
});

const open_url = { label: "Open", intent: "x", name: "open", params: [{ name: "url", type: "string" as const, main: true }], runs_in: "background" as const, run: () => assert.fail() };

// A line the test finishes by hand: the reply of `open_cmdline` stays pending until `reply` is called.
function pending_line() {
  const replies: ((reply: unknown) => void)[] = [];
  return { open_cmdline: () => new Promise<unknown>((resolve) => replies.push(resolve)), reply: (value: unknown) => replies[0]!(value) };
}
const turn = () => new Promise((resolve) => setImmediate(resolve));

test("a prompt waits for the line, and the next step runs after the user submits", async () => {
  const closed: string[] = [];
  const line = pending_line();
  const { deps, log } = make_fake({ "open.url": open_url, "tab.close": { label: "Close", intent: "x", runs_in: "background", run: () => void closed.push("closed") } }, { open_cmdline: line.open_cmdline });
  const running = create_router(deps).run({ invocations: [{ id: "open.url", prompt: { param: "url" } }, { id: "tab.close" }], mode: "normal", may_prompt: true });
  await turn();
  assert.deepEqual(closed, []);
  line.reply({ ok: true });
  assert.deepEqual(await running, { ok: true });
  assert.deepEqual(closed, ["closed"]);
  assert.deepEqual(log, []);
});

test("a cancelled line stops the sequence with no toast and stores nothing", async () => {
  const closed: string[] = [];
  const line = pending_line();
  const { deps, log, slots } = make_fake({ "open.url": open_url, "tab.close": { label: "Close", intent: "x", runs_in: "background", run: () => void closed.push("closed") } }, { open_cmdline: line.open_cmdline });
  const running = create_router(deps).run({ invocations: [{ id: "tab.close" }, { id: "open.url", prompt: { param: "url" } }, { id: "tab.close" }], mode: "normal", may_prompt: true });
  await turn();
  line.reply({ ok: true, cancelled: true });
  assert.deepEqual(await running, { ok: true, cancelled: true });
  assert.deepEqual(closed, ["closed"]);
  assert.deepEqual(log, []);
  assert.equal(slots.normal, undefined);
});

test("a line that fails to open stops the sequence with one toast", async () => {
  const closed: string[] = [];
  const { deps, log } = make_fake(
    { "open.url": open_url, "tab.close": { label: "Close", intent: "x", runs_in: "background", run: () => void closed.push("closed") } },
    { open_cmdline: async () => ({ ok: false, message: "The command line is already open" }) },
  );
  const response = await create_router(deps).run({ invocations: [{ id: "open.url", prompt: { param: "url" } }, { id: "tab.close" }], mode: "normal", may_prompt: true });
  assert.equal(response.ok, false);
  assert.deepEqual(closed, []);
  assert.deepEqual(log, ["refuse 7 The command line is already open"]);
});

test("a content step waits for its answer: done goes on, failed stops with one toast, cancelled stops quietly, no answer is done", async () => {
  const commands = {
    "page.look": { label: "Look", intent: "x", runs_in: "content" as const },
    "tab.close": { label: "Close", intent: "x", runs_in: "background" as const, run: () => void ran.push("closed") },
  };
  const ran: string[] = [];
  const cases: [unknown, boolean, string[]][] = [
    [{ ok: true }, true, ["closed"]],
    [undefined, true, ["closed"]],
    [{ ok: true, cancelled: true }, true, []],
    [{ ok: false, message: "No hints on this page" }, false, []],
  ];
  for (const [answer, ok, expected] of cases) {
    ran.length = 0;
    const { deps, log } = make_fake(commands, { send_to_tab: async () => answer });
    const response = await create_router(deps).run({ invocations: [{ id: "page.look" }, { id: "tab.close" }], mode: "normal" });
    assert.equal(response.ok, ok);
    assert.deepEqual(ran, expected);
    assert.deepEqual(log, ok ? [] : ["refuse 7 No hints on this page"]);
  }
});

test("a content step whose reply is lost refuses with the page message and stops", async () => {
  const ran: string[] = [];
  const { deps, log } = make_fake(
    {
      "page.look": { label: "Look", intent: "x", runs_in: "content" },
      "tab.close": { label: "Close", intent: "x", runs_in: "background", run: () => void ran.push("closed") },
    },
    { send_to_tab: async () => { throw new Error("The message channel closed"); } },
  );
  const response = await create_router(deps).run({ invocations: [{ id: "page.look" }, { id: "tab.close" }], mode: "normal" });
  assert.equal(response.ok, false);
  assert.deepEqual(ran, []);
  assert.deepEqual(log, ["refuse 7 Look needs a page DesertFox runs on"]);
});

test("a prompt that was filled in stores nothing, because the line stores the command it runs", async () => {
  const { deps, slots } = make_fake({ "open.url": open_url, "tab.echo": { label: "Echo", intent: "x", runs_in: "background", run: () => {} } });
  await create_router(deps).run({ invocations: [{ id: "tab.echo" }, { id: "open.url", prompt: { param: "url" } }], mode: "normal", may_prompt: true });
  assert.equal(slots.normal, undefined);
});

test("without may_prompt a missing arg or a prompt gets the validation failure", async () => {
  const { deps, log } = make_fake({
    "open.url": { label: "Open", intent: "x", name: "open", params: [{ name: "url", type: "string", main: true }], runs_in: "background", run: () => assert.fail() },
  });
  const router = create_router(deps);
  const missing = await router.run({ invocations: [{ id: "open.url" }], mode: "normal" });
  assert.deepEqual(missing.ok === false && missing.refusal.message, "missing <url>");
  const prompted = await router.run({ invocations: [{ id: "open.url", prompt: { param: "url" } }], mode: "normal" });
  assert.equal(prompted.ok, false);
  assert.ok(log.every((entry) => entry.startsWith("refuse")), log.join());
});

test("a prompt binding with a bad fixed arg refuses instead of opening the line", async () => {
  const { deps, log } = make_fake({
    "open.url": {
      label: "Open",
      intent: "x",
      name: "open",
      params: [{ name: "url", type: "string", main: true }, { name: "where", type: "enum", values: ["here", "tab"], default: "here" }],
      runs_in: "background",
      run: () => assert.fail(),
    },
  });
  const response = await create_router(deps).run({
    invocations: [{ id: "open.url", args: { where: "bogus" }, prompt: { param: "url" } }],
    mode: "normal",
    may_prompt: true,
  });
  assert.equal(response.ok, false);
  assert.match(log[0]!, /^refuse 7 where expects/);
});

test("a reply lost after the line opened on a live page is cancelled, as when Enter navigates this tab", async () => {
  const ran: string[] = [];
  const { deps, log } = make_fake(
    { "open.url": open_url, "tab.close": { label: "Close", intent: "x", runs_in: "background", run: () => void ran.push("closed") } },
    { open_cmdline: async () => { throw new Error("The message channel closed"); } },
  );
  const response = await create_router(deps).run({ invocations: [{ id: "open.url", prompt: { param: "url" } }, { id: "tab.close" }], mode: "normal", may_prompt: true });
  assert.deepEqual(response, { ok: true, cancelled: true });
  assert.deepEqual(ran, []);
  assert.deepEqual(log, []);
});

test("a background command that returns a failed outcome stops the sequence with one toast", async () => {
  const ran: string[] = [];
  const { deps, log } = make_fake({
    "tab.fail": { label: "Fail", intent: "x", runs_in: "background", run: () => ({ ok: false, message: "nothing to do" }) },
    "tab.close": { label: "Close", intent: "x", runs_in: "background", run: () => void ran.push("closed") },
  });
  const response = await create_router(deps).run({ invocations: [{ id: "tab.fail" }, { id: "tab.close" }], mode: "normal" });
  assert.equal(response.ok, false);
  assert.deepEqual(ran, []);
  assert.deepEqual(log, ["refuse 7 nothing to do"]);
});

// A content step the test answers by hand, like a hint pick that the user has not made yet.
function pending_content() {
  const replies: ((reply: unknown) => void)[] = [];
  return { send_to_tab: () => new Promise<unknown>((resolve) => replies.push(resolve)), reply: (value: unknown) => replies.shift()!(value) };
}
const waiting_commands = (ran: string[]) => ({
  "hint.run": { label: "Hint", intent: "x", runs_in: "content" as const },
  "tab.next": { label: "Next", intent: "x", runs_in: "background" as const, run: () => void ran.push("tab.next") },
});

test("a waiting content step resumes the sequence after the pick, and not before", async () => {
  const ran: string[] = [];
  const pick = pending_content();
  const { deps } = make_fake(waiting_commands(ran), { send_to_tab: pick.send_to_tab });
  const running = create_router(deps).run({ invocations: [{ id: "hint.run" }, { id: "tab.next" }], mode: "normal" });
  await turn();
  assert.deepEqual(ran, []);
  pick.reply({ ok: true });
  assert.deepEqual(await running, { ok: true });
  assert.deepEqual(ran, ["tab.next"]);
});

test("Escape on a waiting content step cancels the rest with no toast", async () => {
  const ran: string[] = [];
  const pick = pending_content();
  const { deps, log } = make_fake(waiting_commands(ran), { send_to_tab: pick.send_to_tab });
  const running = create_router(deps).run({ invocations: [{ id: "hint.run" }, { id: "tab.next" }], mode: "normal" });
  await turn();
  pick.reply({ ok: true, cancelled: true });
  assert.deepEqual(await running, { ok: true, cancelled: true });
  assert.deepEqual(ran, []);
  assert.deepEqual(log, []);
});

test("a background step then a content step sends the content step to the tab that is active by then", async () => {
  let active = 1;
  const sent: [number, number | undefined][] = [];
  const { deps } = make_fake(
    {
      "tab.next": { label: "Next", intent: "x", runs_in: "background", run: () => void active++ },
      "scroll.to": { label: "Scroll", intent: "x", runs_in: "content" },
    },
    {
      active_tab: async () => ({ tab_id: active, window_id: 1, url: undefined }),
      send_to_tab: async (tab_id, _message, frame_id) => void sent.push([tab_id, frame_id]),
    },
  );
  await create_router(deps).run({ invocations: [{ id: "tab.next" }, { id: "scroll.to" }], mode: "normal", sender_tab_id: 1, frame_id: 3 });
  assert.deepEqual(sent, [[2, 0]]);
});

test("a context source that expands to text the schema refuses is refused before the command runs", async () => {
  const seen: unknown[] = [];
  const commands = {
    "settings.set": {
      label: "Set",
      intent: "x",
      name: "set",
      params: [
        { name: "name", type: "string", values: ["light_intensity"], strict: true },
        { name: "value", type: "string", main: true, optional: true, value_of: "name" },
      ],
      runs_in: "background",
      run: (_ctx: unknown, args: unknown) => void seen.push(args),
    },
    "page.pick": {
      label: "Pick",
      intent: "x",
      params: [{ name: "pick", type: "string", main: true, pattern: "^[a-z]+$" }],
      runs_in: "background",
      run: (_ctx: unknown, args: unknown) => void seen.push(args),
    },
  } as const;
  const bad = make_fake(commands, { ask_selection: async () => "9" });
  const refused = await create_router(bad.deps).run({ invocations: [{ id: "settings.set", args: { name: "light_intensity", value: { from: "selection" } } }], mode: "normal" });
  assert.equal(refused.ok, false);
  assert.match(refused.ok ? "" : refused.refusal.message, /light_intensity: expected a whole number from 1 to 5/);
  const unmatched = await create_router(bad.deps).run({ invocations: [{ id: "page.pick", args: { pick: { from: "selection" } } }], mode: "normal" });
  assert.equal(unmatched.ok, false);
  assert.deepEqual(seen, []);
  const good = make_fake(commands, { ask_selection: async () => "4" });
  assert.deepEqual(await create_router(good.deps).run({ invocations: [{ id: "settings.set", args: { name: "light_intensity", value: { from: "selection" } } }], mode: "normal" }), { ok: true });
  assert.deepEqual(seen, [{ name: "light_intensity", value: "4" }]);
});

test("an optional param with a blank expansion reaches the handler as empty, an empty selection keeps its marker as empty text, and a content command is rechecked", async () => {
  const seen: unknown[] = [];
  const commands = {
    "page.name": {
      label: "Name",
      intent: "x",
      params: [{ name: "name", type: "string", main: true, optional: true, values: ["a"], strict: true }],
      runs_in: "background",
      run: (_ctx: unknown, args: unknown) => void seen.push(args),
    },
    "page.pick": {
      label: "Pick",
      intent: "x",
      params: [{ name: "pick", type: "string", main: true, pattern: "^[a-z]+$" }],
      runs_in: "content",
    },
  } as const;
  const blank = make_fake(commands, { read_clipboard: async () => "   ", ask_selection: async () => "" });
  const pick = { name: { from: "clipboard" } };
  assert.deepEqual(await create_router(blank.deps).run({ invocations: [{ id: "page.name", args: pick }], mode: "normal" }), { ok: true });
  assert.deepEqual(seen, [{ name: "" }]);
  const empty = make_fake(commands, { ask_selection: async () => "", runs_with_empty: async () => true });
  const calls = seen.length;
  assert.deepEqual(await create_router(empty.deps).run({ invocations: [{ id: "page.name", args: { name: { from: "selection" } } }], mode: "normal" }), { ok: true });
  assert.equal(seen.length, calls + 1);
  assert.deepEqual(seen.at(-1), { name: "" });
  const content = make_fake(commands, { ask_selection: async () => "9" });
  const refused = await create_router(content.deps).run({ invocations: [{ id: "page.pick", args: { pick: { from: "selection" } } }], mode: "normal" });
  assert.equal(refused.ok, false);
  assert.ok(content.log.every((entry) => !entry.startsWith("send")), content.log.join());
});

test("while off nothing runs: a slot chord, a snippet call or a replay is refused with no side effect", async () => {
  const seen: unknown[] = [];
  const { deps } = make_fake(
    { "tab.close": { label: "Close Tab", intent: "x", params: [], runs_in: "background", run: () => void seen.push("ran") } },
    { is_disabled: async () => true },
  );
  const response = await create_router(deps).run({ invocations: [{ id: "tab.close" }], mode: "normal" });
  assert.deepEqual(response, { ok: false, refusal: { id: "desertfox.off", message: "DesertFox is off" } });
  assert.deepEqual(seen, []);
});

test("a bookmark_title prefill types the title of the page's bookmark, and nothing when the page has none", async () => {
  const commands = { "bookmark.rename": { label: "Rename", intent: "x", params: [{ name: "title", type: "string", rest: true, main: true }], runs_in: "background", run: () => assert.fail() } } as const;
  const binding = { id: "bookmark.rename", prompt: { param: "title", prefill: { from: "bookmark_title" } as const } };
  const asked: (string | undefined)[] = [];
  const titled = make_fake(commands, { bookmark_title: async (url) => (asked.push(url), "Saved title") });
  await create_router(titled.deps).run({ invocations: [binding], mode: "normal", may_prompt: true });
  assert.deepEqual([titled.log, asked], [["cmdline 7 0 bookmark.rename Saved title"], ["https://example.org/"]]);
  const none = make_fake(commands, { bookmark_title: async () => undefined });
  await create_router(none.deps).run({ invocations: [binding], mode: "normal", may_prompt: true });
  assert.deepEqual(none.log, ["cmdline 7 0 bookmark.rename "]);
});

test("a lost reply is done when the caller says the tab navigated, and refuses when it says no or throws", async () => {
  const cases: [string, () => Promise<boolean>, boolean][] = [
    ["navigated", async () => true, true],
    ["did not navigate", async () => false, false],
    ["threw", async () => Promise.reject(new Error("gone")), false],
  ];
  for (const [name, lost_reply_is_done, is_done] of cases) {
    const log: string[] = [];
    const { deps } = make_fake(
      { "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content" } },
      { send_to_tab: async () => { throw new Error("page unloaded"); }, show_refusal: async (_tab_id, refusal) => void log.push(refusal.message) },
    );
    const response = await create_router(deps).run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 1, lost_reply_is_done });
    assert.equal(response.ok, is_done, name);
    assert.deepEqual(log, is_done ? [] : ["Scroll needs a page DesertFox runs on"], name);
  }
});

test("a content command that finds no page runs through the module's stand-in when it has one, and refuses when it has none or the stand-in says nothing", async () => {
  const commands = { "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content" } } as const;
  const gone = { send_to_tab: async () => { throw new Error("no content script"); } };
  const asked: [string, number][] = [];
  const served = make_fake(commands, { ...gone, run_without_page: async (id, _args, tab_id) => (asked.push([id, tab_id]), { ok: true }) });
  assert.equal((await create_router(served.deps).run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 1 })).ok, true);
  assert.deepEqual(asked, [["scroll.lines", 1]]);
  // The stand-in also hears whether the panel's page sent the run, so it can tell a typed line from a key.
  const lines: boolean[] = [];
  const framed = make_fake(commands, { ...gone, run_without_page: async (_id, _args, _tab_id, from_panel) => (lines.push(from_panel), { ok: true }) });
  await create_router(framed.deps).run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 1, from_panel: true });
  await create_router(framed.deps).run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 1 });
  assert.deepEqual(lines, [true, false]);
  const refused = make_fake(commands, { ...gone, run_without_page: async () => ({ ok: false, message: "The headings of this page cannot be read" }) });
  const refusal = await create_router(refused.deps).run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 1 });
  assert.deepEqual(refusal.ok === false && refusal.refusal.message, "The headings of this page cannot be read");
  for (const stand_in of [undefined, async () => undefined]) {
    const none = make_fake(commands, { ...gone, ...(stand_in && { run_without_page: stand_in }) });
    const response = await create_router(none.deps).run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 1 });
    assert.deepEqual(response.ok === false && response.refusal.message, "Scroll needs a page DesertFox runs on");
  }
  const repeated = make_fake({ "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content", count: "repeat" } }, { ...gone, run_without_page: async () => ({ ok: true }) });
  assert.equal((await create_router(repeated.deps).run({ invocations: [{ id: "scroll.lines", count: 3 }], mode: "normal", sender_tab_id: 1 })).ok, false, "a counted command is not served, so it never repeats through the module");
});

test("a typed mode.insert on a tab with no content script runs the stand-in for a panel run and refuses the rest, and writes no hold", async () => {
  let entered = 0;
  const commands = { "mode.insert": { label: "Insert mode", intent: "x", params: [], runs_in: "background", needs: ["content"], run: () => void entered++ } } as const;
  const asked: [string, number, boolean][] = [];
  const { deps, log } = make_fake(commands, { has_content_script: async () => false, run_without_page: async (id, _args, tab_id, from_panel) => (asked.push([id, tab_id, from_panel]), from_panel ? { ok: true as const } : undefined) });
  const router = create_router(deps);
  assert.equal((await router.run({ invocations: [{ id: "mode.insert" }], mode: "normal", sender_tab_id: 4, from_panel: true })).ok, true);
  assert.equal((await router.run({ invocations: [{ id: "mode.insert" }], mode: "normal", sender_tab_id: 4 })).ok, false);
  assert.deepEqual(asked, [["mode.insert", 4, true], ["mode.insert", 4, false]]);
  assert.equal(entered, 0, "the hold is never written");
  assert.deepEqual(log.filter((line) => line.startsWith("refuse")), ["refuse 4 Insert mode needs a page DesertFox runs on"]);
});

test("a typed mode.set with no page reaches the stand-in with its mode and the panel flag, and the router's own refusal shows where the stand-in leaves it", async () => {
  const commands = { "mode.set": { label: "Set mode", intent: "x", params: [{ name: "mode", type: "enum", values: ["caret", "item"], default: "caret" }], runs_in: "content" } } as const;
  const gone = { send_to_tab: async () => { throw new Error("no content script"); } };
  const asked: [string, unknown, number, boolean][] = [];
  const stand_in = async (id: string, args: Record<string, unknown>, tab_id: number, from_panel: boolean) => (asked.push([id, args["mode"], tab_id, from_panel]), args["mode"] === "item" ? undefined : { ok: true as const });
  const fake = make_fake(commands, { ...gone, run_without_page: stand_in });
  const typed = (mode: string) => create_router(fake.deps).run({ invocations: [{ id: "mode.set", args: { mode } }], mode: "normal", sender_tab_id: 4, from_panel: true });
  assert.equal((await typed("caret")).ok, true);
  const refusal = await typed("item");
  assert.deepEqual(refusal.ok === false && refusal.refusal.message, "Set mode needs a page DesertFox runs on");
  assert.deepEqual(asked, [["mode.set", "caret", 4, true], ["mode.set", "item", 4, true]]);
});

test("a content step with no page to run on names its step only during a replay", async () => {
  const cases: [string, number | undefined, string][] = [
    ["a typed key", undefined, "Scroll needs a page DesertFox runs on"],
    ["a replay step", 3, "Macro stopped at step 3: needs a page DesertFox runs on"],
  ];
  for (const [name, macro_step, message] of cases) {
    for (const lost of [false, true]) {
      const log: string[] = [];
      const { deps } = make_fake(
        { "scroll.lines": { label: "Scroll", intent: "x", runs_in: "content", needs: lost ? [] : ["content"] } },
        { has_content_script: async () => false, send_to_tab: async () => { throw new Error("no receiver"); }, show_refusal: async (_tab_id, refusal) => void log.push(refusal.message) },
      );
      await create_router(deps).run({ invocations: [{ id: "scroll.lines" }], mode: "normal", sender_tab_id: 1, ...(macro_step === undefined ? {} : { macro_step }) });
      assert.deepEqual(log, [message], `${name}, ${lost ? "send fails" : "unmet need"}`);
    }
  }
});

const closer = (seen: number[]) => ({
  label: "Close",
  intent: "x",
  runs_in: "background" as const,
  count: "repeat" as const,
  repeat_limit: 20,
  run: () => void seen.push(1),
});

test("a count over the repeat limit is refused, names the count, limit and command, and runs nothing", async () => {
  const seen: number[] = [];
  const { deps, log } = make_fake({ "tab.close": closer(seen) });
  const response = await create_router(deps).run({ invocations: [{ id: "tab.close", count: 100 }], mode: "normal" });
  assert.deepEqual(response, { ok: false, refusal: { id: "tab.close", message: "A count of 100 is over the limit of 20 for tab.close" } });
  assert.deepEqual(seen, []);
  assert.deepEqual(log, ["refuse 7 A count of 100 is over the limit of 20 for tab.close"]);
});

test("a count at exactly the repeat limit runs, and so does no count", async () => {
  const seen: number[] = [];
  const { deps } = make_fake({ "tab.close": closer(seen) });
  const router = create_router(deps);
  assert.deepEqual(await router.run({ invocations: [{ id: "tab.close", count: 20 }], mode: "normal" }), { ok: true });
  assert.equal(seen.length, 20);
  await router.run({ invocations: [{ id: "tab.close" }], mode: "normal" });
  assert.equal(seen.length, 21);
});

test("a sequence with a later step over the limit runs no step", async () => {
  const seen: number[] = [];
  const { deps } = make_fake({ "tab.close": closer(seen), "tab.next": { label: "Next", intent: "x", runs_in: "background", run: () => void seen.push(0) } });
  const response = await create_router(deps).run({ invocations: [{ id: "tab.next" }, { id: "tab.close", count: 21 }], mode: "normal" });
  assert.equal(response.ok, false);
  assert.deepEqual(seen, []);
});

test("the limit gates a param-rule count prefix but not a typed param", async () => {
  const seen: unknown[] = [];
  const { deps } = make_fake({
    "tab.unload": { label: "Unload", intent: "x", runs_in: "background", params: [{ name: "count", type: "int", default: 1 }], count: { param: "count" }, repeat_limit: 20, run: (_ctx, args) => void seen.push(args.count) },
  });
  const router = create_router(deps);
  assert.equal((await router.run({ invocations: [{ id: "tab.unload", count: 21 }], mode: "normal" })).ok, false);
  assert.equal((await router.run({ invocations: [{ id: "tab.unload", args: { count: 100 } }], mode: "normal" })).ok, true);
  assert.deepEqual(seen, [100]);
});

test("a prompt step that may prompt drops its count and is not gated, but is refused when it may not prompt", async () => {
  const seen: number[] = [];
  const commands = { "tab.close": { ...closer(seen), name: "close", params: [{ name: "q", type: "string" as const, main: true }] } };
  const step = { id: "tab.close", count: 100, prompt: { param: "q" } };
  const prompting = make_fake(commands);
  assert.deepEqual(await create_router(prompting.deps).run({ invocations: [step], mode: "normal", may_prompt: true }), { ok: true });
  assert.ok(prompting.log.some((line) => line.startsWith("cmdline")));
  const silent = make_fake(commands);
  assert.equal((await create_router(silent.deps).run({ invocations: [step], mode: "normal" })).ok, false);
  assert.deepEqual(seen, []);
});

test("a replayed step over the limit is refused with instant set", async () => {
  const seen: number[] = [];
  const { deps } = make_fake({ "tab.close": closer(seen) });
  const response = await create_router(deps).run({ invocations: [{ id: "tab.close", count: 50 }], mode: "normal", instant: true });
  assert.equal(response.ok, false);
  assert.deepEqual(seen, []);
});

const SEARCH_DEFAULT = { from: "selection", then: "search_query" } as const;
const search_command = (seen: unknown[]) => ({
  "open.go": { label: "Go", intent: "x", name: "go", params: [{ name: "q", type: "string" as const, main: true, default: SEARCH_DEFAULT }], runs_in: "background" as const, run: (_context: unknown, args: unknown) => void seen.push(args) },
});

test("a default of selection then search_query opens the line with the page query typed in, and the selection wins when there is one", async () => {
  const seen: unknown[] = [];
  const results = { ask_selection: async () => "", search_query: async (url: string | undefined) => (url === "https://example.org/" ? "rust" : undefined) };
  const typed = make_fake(search_command(seen), results);
  await create_router(typed.deps).run({ invocations: [{ id: "open.go" }], mode: "normal", may_prompt: true });
  await create_router(make_fake(search_command(seen), { ...results, ask_selection: async () => "picked" }).deps).run({ invocations: [{ id: "open.go" }], mode: "normal", may_prompt: true });
  assert.deepEqual(typed.log, ["cmdline 7 0 go rust"]);
  assert.deepEqual(seen, [{ q: "picked" }]);
});

test("with nobody to type (no may_prompt) the chain runs on the page query", async () => {
  const seen: unknown[] = [];
  const { deps } = make_fake(search_command(seen), { ask_selection: async () => "", search_query: async () => "rust" });
  await create_router(deps).run({ invocations: [{ id: "open.go" }], mode: "normal" });
  assert.deepEqual(seen, [{ q: "rust" }]);
});

test("a command that runs with the param empty never takes the page query", async () => {
  const seen: unknown[] = [];
  const { deps, log } = make_fake(search_command(seen), { ask_selection: async () => "", search_query: async () => "rust", runs_with_empty: async () => true });
  await create_router(deps).run({ invocations: [{ id: "open.go" }], mode: "normal", may_prompt: true });
  assert.deepEqual(seen, [{ q: "" }]);
  assert.deepEqual(log, []);
});

test("off a results page the chain falls back to the empty selection: the line opens with the param left open", async () => {
  const { deps, log } = make_fake(search_command([]), { ask_selection: async () => "" });
  const response = await create_router(deps).run({ invocations: [{ id: "open.go" }], mode: "normal", may_prompt: true });
  assert.deepEqual(response, { ok: true });
  assert.deepEqual(log, ["cmdline 7 0 go "]);
});

test("a prompt prefilled from the chain types the page query into the line", async () => {
  const { deps, log } = make_fake(search_command([]), { ask_selection: async () => "", search_query: async () => "rust lang" });
  await create_router(deps).run({ invocations: [{ id: "open.go", prompt: { param: "q", prefill: SEARCH_DEFAULT } }], mode: "normal", may_prompt: true });
  assert.deepEqual(log, ["cmdline 7 0 go rust lang"]);
});

test("@search_query typed outside a results page refuses with a message", async () => {
  const { deps, log } = make_fake(search_command([]), { search_query: async () => undefined });
  const response = await create_router(deps).run({ invocations: [{ id: "open.go", args: { q: { from: "search_query" } } }], mode: "normal" });
  assert.equal(response.ok, false);
  assert.match(JSON.stringify(response) + log.join(), /search_query is not available here/);
});

// A command that moves the view and says so, next to one that does not. The content ones answer through `send_to_tab`.
const jump_commands = {
  "scroll.to": { label: "To", intent: "x", params: [{ name: "percent", type: "float" as const }], runs_in: "content" as const, count: { param: "percent" }, jumps: true },
  "scroll.by": { label: "By", intent: "x", runs_in: "content" as const, count: "repeat" as const },
  "open.go": {
    label: "Go",
    intent: "x",
    params: [{ name: "where", type: "enum" as const, values: ["here", "tab"], default: "here" }],
    runs_in: "background" as const,
    jumps: (args: Record<string, unknown>) => args.where === "here",
    run: () => {},
  },
};

function make_jumps(overrides: Parameters<typeof make_fake>[1] = {}) {
  const fake = make_fake(jump_commands, {
    // The page that answers is the one on the active tab's address.
    read_offset: async () => {
      fake.log.push("read");
      return { x: 3, y: 420, url: (await fake.deps.active_tab())?.url ?? "" };
    },
    record_jump: async (window_id, is_private, entry) => void fake.log.push(`record ${window_id} ${is_private} ${JSON.stringify(entry)}`),
    ...overrides,
  });
  return fake;
}

test("a command that jumps records the place it left, after it ran", async () => {
  const fake = make_jumps();
  const response = await create_router(fake.deps).run({ invocations: [{ id: "scroll.to", args: { percent: 0 } }], mode: "normal", sender_tab_id: 7 });
  assert.deepEqual(response, { ok: true });
  assert.equal(fake.log[0], "read");
  assert.ok(fake.log[1]!.startsWith("send 7"));
  assert.equal(fake.log[2], 'record 1 false {"url":"https://example.org/","x":3,"y":420}');
});

test("the result row ends gg and G run page.item to an end, which records the place it left, and a step does not", async () => {
  const bind = DEFAULT_SITE_ROWS.find((entry) => entry.name === "google")!.row.keymap!.item! as Record<string, { id: string; args: { direction: string } }>;
  assert.deepEqual([bind["gg"]!.id, bind["gg"]!.args.direction, bind["G"]!.id, bind["G"]!.args.direction], ["page.item", "first", "page.item", "last"]);
  for (const [direction, recorded] of [["first", 1], ["last", 1], ["down", 0]] as const) {
    const fake = make_jumps({ get_command: (id) => registry.get(id) });
    await create_router(fake.deps).run({ invocations: [{ id: "page.item", args: { selector: "li", direction } }], mode: "normal", sender_tab_id: 7 });
    assert.equal(fake.log.filter((line) => line.startsWith("record")).length, recorded, direction);
  }
});

test("the offset read finishes before the command runs, so the command cannot move the view first", async () => {
  let release: (offset: { x: number; y: number; url: string }) => void = () => {};
  const fake = make_jumps({ read_offset: () => new Promise((resolve) => (release = resolve)) });
  const running = create_router(fake.deps).run({ invocations: [{ id: "scroll.to", args: { percent: 0 } }], mode: "normal", sender_tab_id: 7 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fake.log.length, 0, "the command started before the read ended");
  release({ x: 0, y: 9, url: "https://example.org/" });
  await running;
  assert.ok(fake.log[0]!.startsWith("send 7"));
  assert.ok(fake.log[1]!.startsWith("record 1 false"));
});

test("a command without the flag pays no read and records nothing", async () => {
  const fake = make_jumps();
  await create_router(fake.deps).run({ invocations: [{ id: "scroll.by", count: 5 }], mode: "normal", sender_tab_id: 7 });
  assert.ok(!fake.log.includes("read"));
  assert.ok(!fake.log.some((line) => line.startsWith("record")));
});

test("a count that fills the param does not stop the flag: 50 then scroll.to is a jump, 5 then scroll.by is not", async () => {
  const fake = make_jumps();
  await create_router(fake.deps).run({ invocations: [{ id: "scroll.to", count: 50 }], mode: "normal", sender_tab_id: 7 });
  assert.ok(fake.log.some((line) => line.startsWith("record")));
});

test("a flag that depends on the args records only when the args move the view in this tab", async () => {
  const here = make_jumps();
  await create_router(here.deps).run({ invocations: [{ id: "open.go" }], mode: "normal", sender_tab_id: 7 });
  assert.equal(here.log.filter((line) => line.startsWith("record")).length, 1);
  const elsewhere = make_jumps();
  await create_router(elsewhere.deps).run({ invocations: [{ id: "open.go", args: { where: "tab" } }], mode: "normal", sender_tab_id: 7 });
  assert.deepEqual(elsewhere.log, []);
});

test("a refused command records nothing", async () => {
  const fake = make_jumps({ send_to_tab: async () => ({ ok: false, message: "No match" }) });
  const response = await create_router(fake.deps).run({ invocations: [{ id: "scroll.to", args: { percent: 0 } }], mode: "normal", sender_tab_id: 7 });
  assert.equal(response.ok, false);
  assert.ok(!fake.log.some((line) => line.startsWith("record")));
  const bad_args = make_jumps();
  await create_router(bad_args.deps).run({ invocations: [{ id: "scroll.to", args: { percent: "x" } }], mode: "normal", sender_tab_id: 7 });
  assert.ok(!bad_args.log.includes("read"), "a bad argument read the offset");
});

test("a page that cannot answer the read runs the command and records nothing", async () => {
  const fake = make_jumps({ read_offset: async () => undefined });
  const response = await create_router(fake.deps).run({ invocations: [{ id: "scroll.to", args: { percent: 0 } }], mode: "normal", sender_tab_id: 7 });
  assert.deepEqual(response, { ok: true });
  assert.ok(fake.log[0]!.startsWith("send 7"));
  assert.ok(!fake.log.some((line) => line.startsWith("record")));
});

test("a read that never answers holds the command no longer than the limit", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const fake = make_jumps({ read_offset: () => new Promise(() => {}) });
  const running = create_router(fake.deps).run({ invocations: [{ id: "scroll.to", args: { percent: 0 } }], mode: "normal", sender_tab_id: 7 });
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  context.mock.timers.tick(JUMP_READ_TIMEOUT_MS);
  assert.deepEqual(await running, { ok: true });
  assert.ok(fake.log[0]!.startsWith("send 7"));
  assert.ok(!fake.log.some((line) => line.startsWith("record")));
});

test("a private tab records as private, and a command from a child frame records nothing", async () => {
  const fake = make_jumps({ active_tab: async () => ({ tab_id: 7, window_id: 4, url: "https://example.org/a#b", incognito: true }), get_tab: async (tab_id) => ({ tab_id, window_id: 4, url: "https://example.org/a#b", incognito: true }) });
  await create_router(fake.deps).run({ invocations: [{ id: "scroll.to", args: { percent: 0 } }], mode: "normal", sender_tab_id: 7 });
  assert.equal(fake.log.find((line) => line.startsWith("record")), 'record 4 true {"url":"https://example.org/a","x":3,"y":420}');
  const framed = make_jumps();
  await create_router(framed.deps).run({ invocations: [{ id: "scroll.to", args: { percent: 0 } }], mode: "normal", sender_tab_id: 7, frame_id: 3 });
  assert.ok(!framed.log.includes("read"));
});

test("a record the list refuses does not fail the command", async () => {
  const fake = make_jumps({ record_jump: async () => Promise.reject(new Error("URL too long")) });
  const response = await create_router(fake.deps).run({ invocations: [{ id: "scroll.to", args: { percent: 0 } }], mode: "normal", sender_tab_id: 7 });
  assert.deepEqual(response, { ok: true });
});

test("an offset from a page that replaced the one read before records nothing", async () => {
  const fake = make_jumps({ read_offset: async () => ({ x: 0, y: 900, url: "https://other.example/" }) });
  const response = await create_router(fake.deps).run({ invocations: [{ id: "scroll.to", args: { percent: 0 } }], mode: "normal", sender_tab_id: 7 });
  assert.deepEqual(response, { ok: true });
  assert.ok(!fake.log.some((line) => line.startsWith("record")));
  const same_page = make_jumps({ read_offset: async () => ({ x: 0, y: 900, url: "https://example.org/#later" }) });
  await create_router(same_page.deps).run({ invocations: [{ id: "scroll.to", args: { percent: 0 } }], mode: "normal", sender_tab_id: 7 });
  assert.ok(same_page.log.some((line) => line.startsWith("record")), "a hash change keeps the page");
});

// Focus moves to the new tab only after the async switch, so a held key's repeats all come from the tab it started in.
test("repeated tab.next from one sender tab advance from the active tab, and a press stays relative to the sender", async () => {
  let active = 1;
  const { deps } = make_fake(
    { "tab.next": { label: "Next Tab", intent: "x", runs_in: "background", run: (ctx) => void (active = ctx.tab_id! + 1) } },
    { active_tab: async () => ({ tab_id: active, window_id: 1, url: "https://example.org/" }), get_tab: async (tab_id) => ({ tab_id, window_id: 1, url: "https://example.org/" }) },
  );
  const router = create_router(deps);
  const next = (repeat: boolean) => router.run({ invocations: [{ id: "tab.next" }], mode: "normal", sender_tab_id: 1, ...(repeat && { repeat: true as const }) });
  await next(true);
  await next(true);
  await next(true);
  assert.equal(active, 4);
  active = 1;
  await next(false);
  active = 5;
  await next(false);
  assert.equal(active, 2);
});

// A tab switch that settles after the next repeat arrives: `active` moves only when the switch finishes.
function slow_switch(overrides: Partial<Parameters<typeof make_fake>[1]> = {}) {
  const window_of = (tab_id: number) => (tab_id > 10 ? 2 : 1);
  const state = { active: new Map<number, number>([[1, 1], [2, 11]]), calls: 0, fail_on: -1, focused: 1 };
  const { deps } = make_fake(
    {
      "tab.next": {
        label: "Next Tab",
        intent: "x",
        runs_in: "background",
        run: async (ctx) => {
          const call = state.calls++;
          await new Promise((resolve) => setTimeout(resolve, 5));
          if (call === state.fail_on) throw new Error("switch failed");
          state.active.set(ctx.window_id!, ctx.tab_id! + 1);
        },
      },
    },
    {
      active_tab: async (window_id = state.focused) => ({ tab_id: state.active.get(window_id)!, window_id, url: "https://example.org/" }),
      get_tab: async (tab_id) => ({ tab_id, window_id: window_of(tab_id), url: "https://example.org/" }),
      ...overrides,
    },
  );
  return { state, router: create_router(deps) };
}
const held = (router: ReturnType<typeof create_router>) => router.run({ invocations: [{ id: "tab.next" }], mode: "normal", sender_tab_id: 1, repeat: true });

test("overlapping repeats while a switch is slow advance one tab each", async () => {
  const { state, router } = slow_switch();
  await Promise.all([held(router), held(router)]);
  assert.equal(state.active.get(1), 3);
});

test("a long hold queues no more than one waiting repeat, so nothing runs on after the release", async () => {
  const { state, router } = slow_switch();
  await Promise.all(Array.from({ length: 20 }, () => held(router)));
  assert.equal(state.calls, 2);
  assert.equal(state.active.get(1), 3);
  // The chain is empty again: the next hold starts at once.
  await held(router);
  assert.equal(state.active.get(1), 4);
});

test("a repeat that throws does not jam the queue", async () => {
  const { state, router } = slow_switch();
  state.fail_on = 0;
  const [first, second] = await Promise.all([held(router), held(router)]);
  assert.equal(first.ok, false);
  assert.equal(second.ok, true);
  await held(router);
  assert.equal(state.calls, 3);
});

test("a press does not wait behind the repeat queue", async () => {
  const { state, router } = slow_switch();
  const running = held(router);
  const press = await router.run({ invocations: [{ id: "tab.next" }], mode: "normal", sender_tab_id: 1 });
  assert.equal(press.ok, true);
  assert.equal(state.calls, 2);
  await running;
});

test("repeats in two windows have a queue each", async () => {
  const { state, router } = slow_switch();
  const in_window_2 = () => router.run({ invocations: [{ id: "tab.next" }], mode: "normal", sender_tab_id: 11, repeat: true });
  await Promise.all([held(router), held(router), held(router), in_window_2(), in_window_2()]);
  // Window 1 ran two and dropped the third. Window 2's own limit let both of its repeats run.
  assert.equal(state.calls, 4);
});

test("a queued repeat stays in its window when the focus moves to another one", async () => {
  const { state, router } = slow_switch();
  const both = Promise.all([held(router), held(router)]);
  await new Promise((resolve) => setTimeout(resolve, 2));
  state.focused = 2;
  await both;
  assert.equal(state.active.get(1), 3);
  assert.equal(state.active.get(2), 11);
});

test("a dep that rejects fails its repeat and leaves the chain alive for the next", async () => {
  let asked = 0;
  const { state, router } = slow_switch({ is_disabled: async () => (asked++ === 0 ? Promise.reject(new Error("storage failed")) : false) });
  const [first, second] = await Promise.allSettled([held(router), held(router)]);
  assert.equal(first.status, "rejected");
  assert.equal(second.status, "fulfilled");
  assert.equal(state.calls, 1);
});

test("a step with an arg read from a context source runs with from_source set, and a typed arg does not", async () => {
  const seen: unknown[] = [];
  const commands = { "page.name": { label: "Name", intent: "x", params: [{ name: "name", type: "string", main: true }], runs_in: "background", run: (ctx: { from_source?: true }) => void seen.push(ctx.from_source) } } as const;
  const { deps } = make_fake(commands, { read_clipboard: async () => "about:addons" });
  const router = create_router(deps);
  await router.run({ invocations: [{ id: "page.name", args: { name: { from: "clipboard" } } }], mode: "normal" });
  await router.run({ invocations: [{ id: "page.name", args: { name: "typed" } }], mode: "normal" });
  assert.deepEqual(seen, [true, undefined]);
});

// Keys pressed in a sidebar panel or popup of another add-on. Its frame id is negative, and tab 7 is the tab its window shows.
const SURFACE_FRAME = -44;
const in_surface = { mode: "normal" as const, sender_tab_id: 7, window_id: 1, is_private: false, frame_id: SURFACE_FRAME, surface_kind: "sidebar" as const, from_page: true as const, from_addon: true as const, skip_repeat: true };
const SCROLL = { label: "Scroll", intent: "x", runs_in: "content", count: "repeat" } as const;
const surface_fake = (commands: Parameters<typeof make_fake>[0], overrides: Parameters<typeof make_fake>[1] = {}) => {
  const sends: [number, number | undefined][] = [];
  const refusals: [string, number | undefined][] = [];
  const fake = make_fake(commands, {
    send_to_tab: async (tab_id, _message, frame_id) => void sends.push([tab_id, frame_id]),
    show_refusal: async (_tab_id, refusal, frame_id) => void refusals.push([refusal.message, frame_id]),
    run_without_page: async () => assert.fail("a command of the panel ran on the tab"),
    open_cmdline: async () => assert.fail("a line opened"),
    ...overrides,
  });
  return { ...fake, sends, refusals, run: (request: Partial<Parameters<ReturnType<typeof create_router>["run"]>[0]>) => create_router(fake.deps).run({ ...in_surface, invocations: [], ...request }) };
};

// The notices of a walk go to a tab, so this fake keeps which one.
const walk_fake = (commands: Parameters<typeof make_fake>[0], overrides: Parameters<typeof make_fake>[1] = {}) => {
  const tabs: unknown[] = [];
  const refusals: [string, number | undefined][] = [];
  const fake = surface_fake(commands, { show_refusal: async (tab_id, refusal, frame_id) => (tabs.push(tab_id), void refusals.push([refusal.message, frame_id])), ...overrides });
  return { ...fake, tabs, refusals };
};

test("a panel's own key runs in the panel, over a count and for a held key, whatever tab its window shows by then", async () => {
  let shown = 7;
  const { run, sends } = surface_fake({ "scroll.lines": SCROLL }, { active_tab: async () => ({ tab_id: shown, window_id: 1, url: "https://example.org/" }) });
  assert.deepEqual(await run({ invocations: [{ id: "scroll.lines", count: 2 }] }), { ok: true });
  shown = 8;
  assert.deepEqual(await run({ invocations: [{ id: "scroll.lines" }], repeat: true }), { ok: true });
  assert.ok(sends.length === 2 && sends.every(([, frame_id]) => frame_id === SURFACE_FRAME), JSON.stringify(sends));
});

test("any other background command walks: it runs on the tab the window shows, in its top frame, with its count, as a page's and an add-on's, and its notice goes to the tab", async () => {
  const seen: unknown[] = [];
  const { run, refusals, tabs } = walk_fake({
    "tab.next": { label: "Next", intent: "x", count: "repeat", runs_in: "background", run: (ctx) => void seen.push([ctx.tab_id, ctx.window_id, ctx.frame_id, ctx.from_page, ctx.from_line]) },
    "tab.close": { label: "Close", intent: "x", runs_in: "background", run: () => Promise.reject(new Error("made-up title of the tab")) },
  });
  assert.deepEqual(await run({ invocations: [{ id: "tab.next", count: 3 }] }), { ok: true });
  assert.deepEqual(seen, Array.from({ length: 3 }, () => [7, 1, 0, true, undefined]));
  assert.deepEqual(await run({ invocations: [{ id: "tab.close" }] }), { ok: true }, "the panel's page code hears nothing of the tab");
  assert.deepEqual(refusals, [["made-up title of the tab", 0]]);
  assert.deepEqual(tabs, [7]);
});

test("a popup's key that is not its own runs nowhere and says nothing, and its own key runs in the popup", async () => {
  const { run, sends, refusals } = surface_fake({
    "tab.next": { label: "Next", intent: "x", runs_in: "background", run: () => assert.fail("a key of a popup walked to the tab") },
    "scroll.lines": SCROLL,
  });
  assert.deepEqual(await run({ invocations: [{ id: "tab.next" }], surface_kind: "popup" }), { ok: true });
  assert.deepEqual(await run({ invocations: [{ id: "pane.focus", args: { region: "page" } }], surface_kind: "popup" }), { ok: true });
  assert.deepEqual([sends, refusals], [[], []]);
  assert.deepEqual(await run({ invocations: [{ id: "scroll.lines" }], surface_kind: "popup" }), { ok: true });
  assert.deepEqual(sends, [[7, SURFACE_FRAME]]);
});

test("a walk that is cancelled, over its limit or turned down by its arguments tells the panel nothing", async () => {
  const { run, refusals } = walk_fake({
    "tab.move": { label: "Move", intent: "x", params: [{ name: "offset", type: "int" }], runs_in: "background", run: () => ({ ok: true, cancelled: true }) },
    "tab.pin": { label: "Pin", intent: "x", count: "repeat", repeat_limit: 2, runs_in: "background", run: () => assert.fail("ran") },
  });
  for (const invocation of [{ id: "tab.move", args: { offset: 1 } }, { id: "tab.move", args: { offset: "made-up" } }, { id: "tab.pin", count: 5 }]) assert.deepEqual(await run({ invocations: [invocation] }), { ok: true });
  assert.deepEqual(refusals.map(([, frame_id]) => frame_id), [0, 0]);
});

test("a walk whose window went or changed privacy shows its notice nowhere", async () => {
  for (const overrides of [{ get_tab: async () => undefined, active_tab: async () => undefined }, { get_tab: async () => ({ tab_id: 7, window_id: 1, url: "https://example.org/", incognito: true }) }]) {
    const { run, refusals } = walk_fake({ "tab.next": { label: "Next", intent: "x", runs_in: "background", run: () => assert.fail("ran") } }, overrides);
    assert.deepEqual(await run({ invocations: [{ id: "tab.next" }] }), { ok: true });
    assert.deepEqual(refusals, []);
  }
});

test("a walked command reads @selection in the panel and nothing else of it", async () => {
  const asked: unknown[] = [];
  const saved: unknown[] = [];
  const { run } = walk_fake({ "bookmark.add": { label: "Add", intent: "x", params: [{ name: "title", type: "string" }], runs_in: "background", run: (ctx, args) => void saved.push([ctx.frame_id, ctx.from_source, args["title"]]) } }, { ask_selection: async (tab_id, frame_id) => (asked.push([tab_id, frame_id]), "chosen in the panel") });
  await run({ invocations: [{ id: "bookmark.add", args: { title: { from: "selection" } } }] });
  assert.deepEqual(asked, [[7, SURFACE_FRAME]]);
  assert.deepEqual(saved, [[0, true, "chosen in the panel"]]);
});

test("a walked default that names the selection falls to its next source, read from the tab", async () => {
  const asked: unknown[] = [];
  const searched: unknown[] = [];
  const search = { label: "Search", intent: "x", params: [{ name: "query", type: "string", main: true, default: { from: "selection", then: "search_query" } }], runs_in: "background", run: (_ctx: unknown, args: Record<string, unknown>) => void searched.push(args["query"]) } as const;
  const { run } = walk_fake({ "open.search": search }, { ask_selection: async (tab_id, frame_id) => (asked.push([tab_id, frame_id]), "text of the panel"), search_query: async () => "query of the tab" });
  await run({ invocations: [{ id: "open.search" }] });
  assert.deepEqual(asked, []);
  assert.deepEqual(searched, ["query of the tab"]);
  await run({ invocations: [{ id: "open.search", args: { query: { from: "selection", then: "search_query" } } }] });
  assert.deepEqual(asked, [[7, SURFACE_FRAME]], "the binding wrote it, so the panel's selection is read");
  assert.deepEqual(searched, ["query of the tab", "text of the panel"]);
});

test("a content step whose panel is gone is refused, and nothing stands in for it on the tab", async () => {
  const stood_in: unknown[] = [];
  const { run, refusals } = surface_fake({ "scroll.lines": SCROLL }, { send_to_tab: async () => Promise.reject(new Error("the page went away")), run_without_page: async (id, _args, tab_id) => (stood_in.push([id, tab_id]), { ok: true }) });
  assert.equal((await run({ invocations: [{ id: "scroll.lines" }] })).ok, false);
  assert.deepEqual(stood_in, []);
  assert.deepEqual(refusals.map(([, frame_id]) => frame_id), [SURFACE_FRAME]);
});

test("a command that asks for a value opens no line and reads no source for a prompt, and an empty selection says so in the tab", async () => {
  const go = { label: "Go", intent: "x", name: "go", params: [{ name: "q", type: "string", main: true, default: { from: "selection" } }], runs_in: "background", run: () => assert.fail() } as const;
  const { run, refusals, tabs } = walk_fake({ "open.go": go }, { ask_selection: async () => "", read_clipboard: async () => assert.fail("a source was read") });
  assert.deepEqual(await run({ invocations: [{ id: "open.go", prompt: { param: "q", prefill: { from: "clipboard" } } }], may_prompt: true }), { ok: true });
  assert.deepEqual(refusals, [], "a key that opens a line does nothing");
  assert.deepEqual(await run({ invocations: [{ id: "open.go" }], may_prompt: true }), { ok: true });
  assert.deepEqual([refusals, tabs], [[["q: selection is not available here", 0]], [7]]);
});

test("a command that never runs from a panel, the user's own code and a content command that is not the panel's do nothing at all, and no step before them runs", async () => {
  const step = { label: "Next", intent: "x", runs_in: "background", run: () => assert.fail("a step ran") } as const;
  const { run, refusals, sends } = surface_fake({
    "tab.next": step,
    "my.code": { ...step, user_code: true },
    "page.item": { label: "Item", intent: "x", runs_in: "content" },
    ...Object.fromEntries(SURFACE_NEVER_COMMANDS.map((id) => [id, step])),
  });
  for (const id of [...SURFACE_NEVER_COMMANDS.filter((each) => each !== "mode.insert"), "my.code", "page.item", "no.such"]) {
    assert.deepEqual(await run({ invocations: [{ id }] }), { ok: true }, id);
    assert.deepEqual(await run({ invocations: [{ id: "tab.next" }, { id }] }), { ok: true }, id);
  }
  assert.deepEqual([refusals, sends], [[], []]);
});

test("i in a panel is a mode of the panel alone, and yy copies the address of the tab its window shows, in each format", async () => {
  const sent: unknown[] = [];
  const copied: unknown[] = [];
  const { run } = surface_fake(
    {
      "mode.insert": { label: "Insert", intent: "x", runs_in: "background", run: () => assert.fail("the whole tab went to insert") },
      "mode.set": { label: "Mode", intent: "x", params: [{ name: "mode", type: "enum", values: ["normal", "insert"] }], runs_in: "content" },
      "copy.url": { label: "Copy", intent: "x", params: [{ name: "format", type: "enum", values: ["plain", "canonical", "markdown"], default: "plain" }], runs_in: "content" },
      "copy.page": { label: "Copy page", intent: "x", params: [{ name: "format", type: "enum", values: ["plain", "canonical", "markdown"], default: "plain" }], runs_in: "background", run: (ctx, args) => void copied.push([ctx.tab_id, args["format"]]) },
    },
    { send_to_tab: async (tab_id, message, frame_id) => void sent.push([frame_id, (message as { invocations: unknown }).invocations, tab_id]) },
  );
  assert.deepEqual(await run({ invocations: [{ id: "mode.insert" }] }), { ok: true });
  assert.deepEqual(sent, [[SURFACE_FRAME, [{ id: "mode.set", args: { mode: "insert" } }], 7]]);
  for (const format of ["plain", "canonical", "markdown"]) assert.deepEqual(await run({ invocations: [{ id: "copy.url", args: { format }, bundle: "page" }] }), { ok: true });
  assert.deepEqual(copied, [[7, "plain"], [7, "canonical"], [7, "markdown"]]);
  assert.equal(sent.length, 1, "the panel copied nothing itself");
});

test("a panel's steps stay in its window: a tab that closed or moved gives way to that window's active tab, and in a window that is gone or differs in privacy nothing runs", async () => {
  const ran: unknown[] = [];
  const commands = { "tab.next": { label: "Next", intent: "x", count: "repeat" as const, runs_in: "background" as const, run: (ctx: { tab_id: number | undefined }) => void ran.push(ctx.tab_id) } };
  const here = { tab_id: 8, window_id: 1, url: "https://example.org/" };
  const asked: unknown[] = [];
  const active_tab = async (window_id?: number) => (asked.push(window_id), window_id === 1 ? here : { tab_id: 99, window_id: 2, url: "https://other.example/" });
  for (const get_tab of [async () => undefined, async () => ({ tab_id: 7, window_id: 2, url: "https://example.org/" })]) {
    const { run } = surface_fake(commands, { active_tab, get_tab });
    assert.deepEqual(await run({ invocations: [{ id: "tab.next", count: 2 }] }), { ok: true });
    assert.deepEqual(await run({ invocations: [{ id: "tab.next" }], repeat: true }), { ok: true });
  }
  assert.deepEqual(ran, [8, 8, 8, 8, 8, 8]);
  assert.ok(asked.length > 0 && asked.every((window_id) => window_id === 1), JSON.stringify(asked));
  const lost: Parameters<typeof surface_fake>[1][] = [
    { get_tab: async () => undefined, active_tab: async () => undefined },
    { get_tab: async () => undefined, active_tab: async () => ({ tab_id: 99, window_id: 2, url: "https://other.example/" }) },
    { get_tab: async () => ({ ...here, incognito: true }) },
  ];
  for (const overrides of lost) {
    ran.length = 0;
    const { run } = surface_fake(commands, overrides);
    await run({ invocations: [{ id: "tab.next" }] });
    assert.deepEqual(ran, []);
  }
  // The window goes between two steps, and between two runs of one step.
  for (const invocations of [[{ id: "tab.next" }, { id: "tab.next" }], [{ id: "tab.next", count: 2 }]]) {
    ran.length = 0;
    const { run } = surface_fake(commands, { active_tab: async () => undefined });
    await run({ invocations });
    assert.deepEqual(ran, [7]);
  }
  ran.length = 0;
  await surface_fake(commands).run({ invocations: [{ id: "tab.next" }], window_id: undefined as never });
  assert.deepEqual(ran, [], "no window named");
});

test("print and save as PDF run on the selected tab from a panel", async () => {
  for (const id of ["page.print", "page.save_pdf"]) {
    const ran: unknown[] = [];
    const { run } = surface_fake({ [id]: { label: id, intent: "x", runs_in: "background", run: (ctx) => void ran.push(ctx.tab_id) } });
    assert.deepEqual(await run({ invocations: [{ id }] }), { ok: true });
    assert.deepEqual(ran, [7]);
  }
});

test("no recorder takes a step of a panel, whether the request ends, fails or is cancelled", async () => {
  for (const result of [undefined, { ok: false as const, message: "no" }, { ok: true as const, cancelled: true as const }]) {
    const origins: unknown[] = [];
    const { run } = surface_fake(
      { "open.search": { label: "Search", intent: "x", runs_in: "background", run: () => undefined }, "scroll.lines": SCROLL },
      { send_to_tab: async () => result, record_step: async (_steps, _outcome, origin) => void origins.push([origin.skip_repeat, origin.from_addon]) },
    );
    // Without the caller's own flags, so the frame alone decides.
    for (const id of ["open.search", "scroll.lines"]) await run({ invocations: [{ id }], skip_repeat: false, from_addon: undefined as never });
    assert.deepEqual(origins, [[true, true], [true, true]], JSON.stringify(result));
  }
});

test("a key of the chatbot's page that is no key of its own says so with a toast, and a panel's stays silent", async () => {
  const { run, refusals, sends } = walk_fake({ "cmdline.open": { label: "Open", intent: "x", runs_in: "content" }, "mark.set": { label: "Mark", intent: "x", runs_in: "content" }, "scroll.lines": SCROLL });
  assert.deepEqual(await run({ invocations: [{ id: "cmdline.open", args: {} }], surface_kind: "chat" }), { ok: true });
  assert.deepEqual(refusals, [["This key does not work in the AI chat sidebar", SURFACE_FRAME]]);
  assert.deepEqual(await run({ invocations: [{ id: "mark.set", args: {} }], surface_kind: "sidebar" }), { ok: true });
  assert.equal(refusals.length, 1, "a panel's refusal is silent");
  assert.deepEqual(await run({ invocations: [{ id: "scroll.lines" }], surface_kind: "chat" }), { ok: true });
  assert.deepEqual(sends, [[7, SURFACE_FRAME]], "its own key runs in the page");
});

test("a background command from the chatbot's page walks to the tab its window shows, and its steps count as a web page's text", async () => {
  const seen: unknown[] = [];
  const records: unknown[] = [];
  const { run } = walk_fake({ "tab.next": { label: "Next", intent: "x", runs_in: "background", run: (ctx) => void seen.push([ctx.tab_id, ctx.frame_id]) } }, { record_step: async (_steps, _outcome, origin) => void records.push(origin) });
  assert.deepEqual(await run({ invocations: [{ id: "tab.next" }], surface_kind: "chat", from_addon: undefined as never }), { ok: true });
  assert.deepEqual(seen, [[7, 0]]);
  assert.equal((records[0] as { from_addon: boolean }).from_addon, false, "text of the chatbot's page is no add-on's text");
  await run({ invocations: [{ id: "tab.next" }], surface_kind: "sidebar", from_addon: undefined as never });
  assert.equal((records[1] as { from_addon: boolean }).from_addon, true, "a panel's is");
});
