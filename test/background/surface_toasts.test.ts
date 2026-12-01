// The toasts of commands that quote what the user stored or the tab holds: a panel of another add-on gets the fact alone, and a tab page the full text.
import assert from "node:assert/strict";
import { test } from "node:test";

const pushed: [number, string][] = [];
const on_tabs: [unknown, string][] = [];
type Refused = { refusal: { message: string } };
const area = { get: async () => ({}), set: async () => undefined, remove: async () => undefined };
Object.assign(globalThis, {
  browser: {
    storage: { local: area, session: area, onChanged: { addListener: () => undefined } },
    runtime: { getURL: (path: string) => `moz-extension://own/${path}`, id: "desertfox@test" },
    tabs: { sendMessage: async (_tab_id: number, message: Refused, { frameId }: { frameId: number }) => void on_tabs.push([frameId, message.refusal.message]) },
  },
});

await import("../../src/background/command_modules.ts");
const { reach_locked_tabs } = await import("../../src/background/browser_deps.ts");
const { surface_frame_of } = await import("../../src/background/surfaces.ts");
const { browser_workspaces } = await import("../../src/background/workspace_browser.ts");
const { make_bookmark_handlers } = await import("../../src/commands/bookmark.ts");
const { make_find_page_handlers } = await import("../../src/commands/find.ts");
const { make_quickmark_handlers } = await import("../../src/commands/quickmark.ts");
const { registry } = await import("../../src/shared/registry/builtin.ts");
const { config_toast } = await import("../../src/commands/config.ts");

const STORED = "made-up stored text";
const SURFACE = surface_frame_of(42);
const PANEL = { tab_id: 7, window_id: 1, frame_id: SURFACE, mode: "normal" as const };
const TAB_PAGE = { ...PANEL, frame_id: 0 };

reach_locked_tabs({ send_to_surface: async (frame_id: number, message: Refused) => void pushed.push([frame_id, message.refusal.message]) } as never);
Object.assign(browser_workspaces, { reorder: async () => `${STORED} is now number 2`, rename: async () => STORED });

const said = async (ctx: typeof PANEL, run: (ctx: typeof PANEL, toast: (ctx: unknown, ...rest: string[]) => Promise<void>) => unknown): Promise<string[]> => {
  const texts: string[] = [];
  pushed.length = on_tabs.length = 0;
  await run(ctx, async (_ctx, ...rest) => void texts.push(rest.join(" ")));
  return [...texts, ...pushed.map(([, text]) => text), ...on_tabs.map(([, text]) => text)];
};
const command = (id: string, args: Record<string, unknown>) => (ctx: typeof PANEL) => registry.get(id)!.run!(ctx, args as never);
const FOLDER = { id: "f", path: `Work / ${STORED}`, managed: false, bookmarks: [] };

const TOASTS: Record<string, { run: Parameters<typeof said>[1]; in_panel: string; on_page: string }> = {
  "a quickmark that shadowed another": {
    run: (ctx, toast) => make_quickmark_handlers({ table: async () => ({ g: `https://${STORED.replaceAll(" ", "-")}.test/` }), remove: async () => undefined, toast } as never).delete(ctx, { quickmark: "g" }),
    in_panel: "success Quickmark g deleted",
    on_page: "success Quickmark g deleted, it now opens made-up-stored-text.test/",
  },
  "a bookmark moved": {
    run: (ctx, toast) =>
      make_bookmark_handlers({ folders: async () => [FOLDER], nodes_for_url: async (url: string) => [{ id: "b", url }], tab_url: async () => "https://a.test/", move: async () => undefined, toast } as never).move(ctx, { folder: FOLDER.path, bookmark: "" }),
    in_panel: "success Moved 1 bookmark",
    on_page: `success Moved 1 bookmark to ${FOLDER.path}`,
  },
  "a workspace moved": { run: command("workspace.shift", { direction: "later", steps: 1 }), in_panel: "Workspace numbers set", on_page: `${STORED} is now number 2` },
  "a workspace numbered": { run: command("workspace.number", { number: 2 }), in_panel: "Workspace numbers set", on_page: `${STORED} is now number 2` },
  "a workspace renamed": { run: command("workspace.rename", { name: "typed" }), in_panel: "Workspace is now typed", on_page: `Workspace ${STORED} is now typed` },
  "a find on the tab": {
    run: (ctx, toast) => make_find_page_handlers({ is_private: async () => false, call: async () => ({ ok: true, value: JSON.stringify({ result: 0, current: 3, total: 17, limit: 100 }) }), toast } as never).text(ctx, { text: STORED, direction: "forward" }),
    in_panel: "Searched the tab info",
    on_page: "3/17 info",
  },
  "a value read from a source": { run: (ctx) => command("workspace.rename", { name: "the tab's title" })({ ...ctx, from_source: true } as never), in_panel: "Done", on_page: `Workspace ${STORED} is now the tab's title` },
  "the config reloaded": { run: (ctx, toast) => toast(ctx, config_toast(ctx, { config_dir: `/home/${STORED}`, warnings: 1 })), in_panel: "Config reloaded, with 1 warning(s) on the Help page", on_page: `Config reloaded from /home/${STORED}, with 1 warning(s) on the Help page` },
};

for (const [name, { run, in_panel, on_page }] of Object.entries(TOASTS)) {
  test(`${name}: a panel gets the fact alone, and a tab page the full text`, async () => {
    assert.deepEqual(await said(PANEL, run), [in_panel]);
    assert.deepEqual(await said(TAB_PAGE, run), [on_page]);
  });
}
