// What the background tells a page about the keys typed behind its command: dropped once the user is in another tab, run when the command stayed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { content_handlers } from "../../src/background/content_messages.ts";
import type { ContentDeps } from "../../src/background/content_messages.ts";
import { create_leaf_order, run_leaf } from "../../src/content/run_leaf.ts";
import type { ContentToBackground, RunResponse, TreeLeaf } from "../../src/shared/index.ts";

Object.assign(globalThis, { browser: { runtime: { getURL: (path: string) => `moz-extension://x/${path}` } } });

type Sender = browser.runtime.MessageSender;
const page_of = (tab_id: number): Sender => ({ id: "test@desertfox", url: "https://example.com/", frameId: 0, tab: { id: tab_id, windowId: 1, url: "https://example.com/" } as browser.tabs.Tab });

// `active` is the tab the user is in once the command has run.
function make(active: number | undefined, response: object = { ok: true }, replay_ok = true, ran: string[] = []) {
  const deps = {
    is_own_page: () => false,
    get_config: () => Promise.resolve({ search_engines: {}, settings: {} }),
    media_discovery: { key_ran: async () => {} },
    macro_replay: { wait_unless_from: async () => {}, ended: async () => ({ ok: replay_ok }) },
    cmdline: { target_of: async () => undefined, opened_on_addon_page: async () => false, is_opener: async () => false },
    cmdline_panel: { asker_of: async () => undefined, closed: async () => {} },
    router: { run: async (request: { invocations: { id: string }[] }) => (ran.push(request.invocations[0]!.id), response) },
    router_deps: {
      active_tab: async () => {
        if (active === undefined) throw new Error("no window");
        return { tab_id: active, window_id: 1, url: undefined };
      },
    },
  } as unknown as ContentDeps;
  const handlers = content_handlers(deps);
  return {
    handlers,
    run: (repeat?: boolean) => handlers.run.run({ type: "run", mode: "normal", invocations: [{ id: "mark.jump", args: {} }], ...(repeat !== undefined && { repeat }) } as never, page_of(4)),
    replay_end: (tab_id: number) => handlers.replay_end.run({ type: "replay_end" }, page_of(tab_id)),
  };
}

test("a key that left its tab is answered with `left`, also when it failed", async () => {
  const failed = { ok: false, refusal: { id: "mark.jump", message: "no" } };
  assert.deepEqual(await make(5).run(false), { ok: true, left: true });
  assert.deepEqual(await make(5, failed).run(false), { ...failed, left: true });
});

test("while a macro records, a key the old tab still gets after a tab switch runs ahead of a later key in the new tab", async () => {
  const ran: string[] = [];
  const { handlers } = make(5, { ok: true }, true, ran);
  // One page's keys, wired as `main.ts` wires them while a macro records.
  const page = (tab_id: number) => {
    const in_leaf_order = create_leaf_order();
    const send = (message: ContentToBackground) => handlers.run.run(message as never, page_of(tab_id)) as Promise<RunResponse>;
    return (id: string) => {
      const leaf: TreeLeaf = { kind: "leaf", steps: [{ invocation: { id }, runs_in: "background", count_rule: "repeat" }] };
      void in_leaf_order(leaf, true, () => run_leaf(leaf, undefined, false, send, () => "normal", async () => ({ ok: true }), () => {}));
    };
  };
  const turns = () => new Promise((resolve) => setImmediate(resolve));
  const [press_in_old, press_in_new] = [page(4), page(5)];
  press_in_old("tab.next");
  await turns();
  press_in_old("tab.pin");
  await turns();
  press_in_new("tab.mute");
  await turns();
  assert.deepEqual(ran, ["tab.next", "tab.pin", "tab.mute"]);
});

test("a key that stayed in its tab is answered unchanged, also when it failed or the active tab is unknown", async () => {
  const failed = { ok: false, refusal: { id: "mark.jump", message: "no" } };
  assert.deepEqual(await make(4).run(false), { ok: true });
  assert.deepEqual(await make(4, failed).run(false), failed);
  assert.deepEqual(await make(undefined).run(false), { ok: true });
});

test("a run that holds no keys, a repeat or one a bundle sent, gets no `left` wherever it led", async () => {
  assert.deepEqual(await make(5).run(true), { ok: true });
  assert.deepEqual(await make(5).run(), { ok: true });
});

test("the end of a replay runs the held keys only in the tab the user is in, and nowhere when it failed", async () => {
  assert.deepEqual(await make(5).replay_end(4), { ok: false });
  assert.deepEqual(await make(5).replay_end(5), { ok: true });
  assert.deepEqual(await make(undefined).replay_end(4), { ok: true });
  assert.deepEqual(await make(5, undefined, false).replay_end(5), { ok: false });
});
