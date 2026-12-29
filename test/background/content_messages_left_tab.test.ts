// What the background tells a page about the keys typed behind its command: dropped once the user is in another tab, run when the command stayed.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { content_handlers } from "../../src/background/content_messages.ts";
import type { ContentDeps } from "../../src/background/content_messages.ts";

Object.assign(globalThis, { browser: { runtime: { getURL: (path: string) => `moz-extension://x/${path}` } } });

type Sender = browser.runtime.MessageSender;
const page_of = (tab_id: number): Sender => ({ id: "test@desertfox", url: "https://example.com/", frameId: 0, tab: { id: tab_id, windowId: 1, url: "https://example.com/" } as browser.tabs.Tab });

// `active` is the tab the user is in once the command has run.
function make(first_active: number | undefined, response: object = { ok: true }, replay_ok = true) {
  let active = first_active;
  const deps = {
    is_own_page: () => false,
    get_config: () => Promise.resolve({ search_engines: {}, settings: {} }),
    media_discovery: { key_ran: async () => {} },
    macro_replay: { wait_unless_from: async () => {}, ended: async () => ({ ok: replay_ok }) },
    cmdline: { target_of: async () => undefined, opened_on_addon_page: async () => false, is_opener: async () => false },
    cmdline_panel: { asker_of: async () => undefined, closed: async () => {} },
    router: { run: async () => response },
    router_deps: {
      active_tab: async () => {
        if (active === undefined) throw new Error("no window");
        return { tab_id: active, window_id: 1, url: undefined };
      },
    },
  } as unknown as ContentDeps;
  const handlers = content_handlers(deps);
  return {
    move_to: (tab_id: number) => void (active = tab_id),
    run: (repeat?: boolean) => handlers.run.run({ type: "run", mode: "normal", invocations: [{ id: "mark.jump", args: {} }], ...(repeat !== undefined && { repeat }) } as never, page_of(4)),
    replay_end: (tab_id: number) => handlers.replay_end.run({ type: "replay_end" }, page_of(tab_id)),
  };
}

const LEFT_TAB_HOLD_MS = 500;
const POLL_MS = 25;
const turns = () => new Promise((resolve) => setImmediate(resolve));
// Lets the poll run `ms` of mocked time.
async function pass(ms: number) {
  for (let passed = 0; passed < ms; passed += POLL_MS) {
    mock.timers.tick(POLL_MS);
    await turns();
  }
}

test("a key that left the tab is answered late with `left`, so its page holds the keys until it is hidden", async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  for (const response of [{ ok: true }, { ok: false, refusal: { id: "mark.jump", message: "no" } }]) {
    let answer: unknown;
    void Promise.resolve(make(5, response).run(false)).then((value) => (answer = value));
    await turns();
    await pass(LEFT_TAB_HOLD_MS - POLL_MS);
    assert.equal(answer, undefined);
    await pass(POLL_MS);
    assert.deepEqual(answer, { ...response, left: true });
  }
});

test("a user who comes straight back ends the wait, so the keys typed from then on run", async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const { run, move_to } = make(5);
  let answer: unknown;
  void Promise.resolve(run(false)).then((value) => (answer = value));
  await turns();
  await pass(POLL_MS);
  assert.equal(answer, undefined);
  move_to(4);
  await pass(POLL_MS);
  assert.deepEqual(answer, { ok: true, left: true });
});

test("a key that stayed in its tab is answered at once and unchanged, also when it failed or the active tab is unknown", async () => {
  const failed = { ok: false, refusal: { id: "mark.jump", message: "no" } };
  assert.deepEqual(await make(4).run(false), { ok: true });
  assert.deepEqual(await make(4, failed).run(false), failed);
  assert.deepEqual(await make(undefined).run(false), { ok: true });
});

test("a run that holds no keys, a repeat or one a bundle sent, is answered at once wherever it led", async () => {
  assert.deepEqual(await make(5).run(true), { ok: true });
  assert.deepEqual(await make(5).run(), { ok: true });
});

test("the end of a replay runs the held keys only in the tab the user is in, and nowhere when it failed", async () => {
  assert.deepEqual(await make(5).replay_end(4), { ok: false });
  assert.deepEqual(await make(5).replay_end(5), { ok: true });
  assert.deepEqual(await make(undefined).replay_end(4), { ok: true });
  assert.deepEqual(await make(5, undefined, false).replay_end(5), { ok: false });
});
