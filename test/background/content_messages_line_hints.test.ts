// A `hint` run reaches the module's line stand-in only when the command line panel's own page sent it. The message's own `from_line` field proves nothing, because any script that can send a `run` message sets it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { content_handlers } from "../../src/background/content_messages.ts";
import type { ContentDeps } from "../../src/background/content_messages.ts";
import { create_router } from "../../src/background/router.ts";
import { make_fake } from "./fakes.ts";

Object.assign(globalThis, { browser: { runtime: { getURL: (path: string) => `moz-extension://x/${path}` } } });

type Sender = browser.runtime.MessageSender;
const web_frame: Sender = { id: "test@desertfox", url: "https://example.com/", frameId: 0, tab: { id: 4, windowId: 1, url: "https://example.com/" } as browser.tabs.Tab };
const panel_page: Sender = { id: "test@desertfox", url: "moz-extension://x/cmdline.html?panel=k" };

function make() {
  const asked: boolean[] = [];
  const { deps: router_deps } = make_fake(
    { "hint.run": { label: "Hint", intent: "x", runs_in: "content" } },
    {
      send_to_tab: async () => {
        throw new Error("no content script");
      },
      run_without_page: async (_id, _args, _tab_id, from_panel) => (asked.push(from_panel), { ok: true }),
    },
  );
  const deps = {
    is_own_page: () => false,
    get_config: () => Promise.resolve({ search_engines: {}, settings: {} }),
    media_discovery: { key_ran: async () => {} },
    macro_replay: { wait_unless_from: async () => {} },
    cmdline: { target_of: async () => undefined, opened_on_addon_page: async () => false },
    cmdline_panel: { asker_of: async (sender: Sender) => (sender === panel_page ? { kind: "panel", tab_id: 4, frame_id: -1, window_id: 1, incognito: false } : undefined), closed: async () => {} },
    surface_line: { asker_of: async () => undefined },
    router: create_router(router_deps),
    router_deps: {},
    tab_visual: { note_run: () => 1, answered: () => {} },
  } as unknown as ContentDeps;
  return { asked, run: (sender: Sender, from_line: boolean) => content_handlers(deps).run.run({ type: "run", mode: "normal", invocations: [{ id: "hint.run", args: {} }], ...(from_line && { from_line: true }) } as never, sender) };
}

test("a run that sets from_line from a page's frame never reaches the line stand-in, and one from the panel's page does", async () => {
  const { asked, run } = make();
  await run(web_frame, true);
  await run(web_frame, false);
  assert.deepEqual(asked, [false, false]);
  await run(panel_page, true);
  assert.deepEqual(asked, [false, false, true]);
});
