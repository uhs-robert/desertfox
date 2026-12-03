// The command line names tabs by id only while its line is open, and what it ran never replays: `.` and a macro would otherwise act on ids the user no longer sees.
import assert from "node:assert/strict";
import { test } from "node:test";
import { content_handlers } from "../../src/background/content_messages.ts";
import type { ContentDeps } from "../../src/background/content_messages.ts";
import { create_router } from "../../src/background/router.ts";
import { create_step_recorder } from "../../src/background/record_step.ts";
import type { CommandContext } from "../../src/shared/command.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";
import { make_fake } from "./fakes.ts";

const fail = () => {
  throw new RuntimeRefusal("no such tab");
};

Object.assign(globalThis, { browser: { runtime: { getURL: (path: string) => `moz-extension://x/${path}` } } });

type Sender = browser.runtime.MessageSender;
const line_frame: Sender = { id: "test@desertfox", url: "moz-extension://x/cmdline.html", frameId: 3, tab: { id: 4, windowId: 1, url: "https://example.com/" } as browser.tabs.Tab };

function make(is_opener: boolean, target_frame?: number) {
  const seen: CommandContext[] = [];
  const origins: { skip_repeat?: boolean | undefined }[] = [];
  const { deps: router_deps, slots } = make_fake({ "tab.act": { label: "Act", intent: "x", runs_in: "background", repeatable: true, run: (ctx) => void (seen.push(ctx), seen.length === 3 && fail()) } });
  // The macro recorder takes a failed step too, so what the recorders are told decides whether stale ids reach a macro.
  const keeping = create_step_recorder(router_deps);
  router_deps.record_step = async (steps, outcome, origin) => {
    origins.push(origin);
    await keeping(steps, outcome, origin);
  };
  const deps = {
    is_own_page: () => true,
    get_config: () => Promise.resolve({ search_engines: {}, settings: {} }),
    media_discovery: { key_ran: async () => {} },
    macro_replay: { wait_unless_from: async () => {} },
    cmdline: { target_of: async () => target_frame, opened_on_addon_page: async () => false, is_opener: async () => is_opener },
    cmdline_panel: { asker_of: async (sender: Sender) => ({ tab_id: sender.tab!.id!, frame_id: sender.frameId!, window_id: 1, incognito: false }), closed: async () => {} },
    router: create_router(router_deps),
    router_deps: {},
  } as unknown as ContentDeps;
  const run = (extra: Record<string, unknown>) => content_handlers(deps).run.run({ type: "run", mode: "normal", invocations: [{ id: "tab.act", args: {} }], ...extra } as never, line_frame);
  return { seen, slots, origins, run };
}

test("a run from a line that redeemed its ticket reaches the command as from an open line, and any other run does not", async () => {
  const open = make(true);
  await open.run({ from_line: true });
  await open.run({});
  assert.deepEqual(open.seen.map((ctx) => ctx.from_open_line), [true, undefined], "the field of the message alone proves nothing without from_line");
  const closed = make(false);
  await closed.run({ from_line: true });
  assert.deepEqual(closed.seen.map((ctx) => ctx.from_open_line), [undefined], "a line whose ticket is gone names no tabs");
});

test("a run the line page sends itself acts in the top frame that hosts the line, where a toast can show", async () => {
  const open = make(true);
  await open.run({ from_line: true, skip_repeat: true });
  assert.equal(open.seen[0]?.frame_id, 0);
  const closed = make(false);
  await closed.run({ from_line: true });
  assert.equal(closed.seen[0]?.frame_id, 3, "any other sender's frame stays its own");
  const for_subframe = make(true, 7);
  await for_subframe.run({ from_line: true, skip_repeat: true });
  assert.equal(for_subframe.seen[0]?.frame_id, 7, "a line for a subframe's keys acts in that subframe");
});

test("a run with skip_repeat leaves what `.` repeats alone, and the same run without it is kept", async () => {
  const kept = make(true);
  await kept.run({ from_line: true });
  assert.equal(kept.slots.normal?.[0]?.id, "tab.act");
  const skipped = make(true);
  await skipped.run({ from_line: true, skip_repeat: true });
  assert.equal(skipped.slots.normal, undefined);
});

test("a run with skip_repeat tells the recorders to skip it when it succeeds and when it fails, so a macro never keeps stale ids", async () => {
  const { origins, run } = make(true);
  await run({ from_line: true, skip_repeat: true });
  await run({ from_line: true, skip_repeat: true });
  assert.equal((await run({ from_line: true, skip_repeat: true }))?.ok, false);
  assert.deepEqual(origins.map((origin) => origin.skip_repeat), [true, true, true]);
  const plain = make(true);
  await plain.run({ from_line: true });
  assert.deepEqual(plain.origins.map((origin) => origin.skip_repeat), [false]);
});

test("a refusal of a list verb in the panel's line shows no toast, and every other refusal still does", async () => {
  const toasts: string[] = [];
  const { deps: router_deps } = make_fake({ "tab.act": { label: "Act", intent: "x", runs_in: "background", run: fail } }, { show_refusal: async (_tab, refusal) => void toasts.push(refusal.message) });
  const router = create_router(router_deps);
  const base = { invocations: [{ id: "tab.act" }], mode: "normal" as const, sender_tab_id: 4 };
  assert.equal((await router.run({ ...base, from_panel: true, from_open_line: true, skip_repeat: true })).ok, false);
  assert.deepEqual(toasts, []);
  await router.run({ ...base, from_open_line: true, skip_repeat: true });
  await router.run({ ...base, from_panel: true, from_open_line: true });
  assert.deepEqual(toasts, ["no such tab", "no such tab"]);
});
