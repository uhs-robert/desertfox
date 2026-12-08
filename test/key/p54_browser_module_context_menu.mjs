// The browser module's `context_menu.open` request: Firefox's own context menu opens over a link of the top page and of a frame of another site, at page zoom 1 and 1.5, and the module refuses a point outside the frame and a frame that is gone.
// The request is written to the module's message list directly, as the extension writes it. The extension's own sender comes with the hint action.
import { createServer } from "node:http";
import { module_steps } from "./browser_module_steps.mjs";
import { evaluate_in_browsing_context } from "./rdp.mjs";

export const areas = ["keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const FROM_EXTENSION = "desertfox_browser_module_from_extension";
const FROM_MODULE = "desertfox_browser_module_from_module";
const PROTOCOL_VERSION = 1;

// The target link and two decoys that sit where a point scaled by the zoom, or divided by it, would land when the module takes the page zoom wrongly. Every box is at the same place in the top page and in the frame.
const LINKS = [
  { id: "target", left: 200, top: 150 },
  { id: "decoy_up", left: 330, top: 240 },
  { id: "decoy_down", left: 147, top: 107 },
];
const link_markup = (name) => LINKS.map(({ id, left, top }) => `<a id="${id}" href="http://example.test/${name}/${id}" style="position:absolute;left:${left}px;top:${top}px;width:40px;height:20px;display:block;background:#cde;">${id}</a>`).join("");
const FRAME_BOX = { left: 500, top: 100, width: 400, height: 300 };

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, sleep, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, open_tab, close_selected_tab, in_selected_page, session_value, set_session_value } = steps;

  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://x").pathname;
    const port = server.address().port;
    const pages = {
      "/outer": `<!doctype html><html><head><meta charset="utf-8"><title>cm</title></head><body style="margin:0">${link_markup("top")}<iframe id="cross" src="http://localhost:${port}/inner" style="position:absolute;left:${FRAME_BOX.left}px;top:${FRAME_BOX.top}px;width:${FRAME_BOX.width}px;height:${FRAME_BOX.height}px;border:0"></iframe></body></html>`,
      "/inner": `<!doctype html><html><body style="margin:0">${link_markup("frame")}</body></html>`,
    };
    response.writeHead(pages[path] === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(pages[path] ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;

  const frame_of_page = () =>
    chrome(`(async () => {
      const top = ${W}.gBrowser.selectedBrowser.browsingContext;
      const child = top.children[0];
      return child ? { id: child.id, pid: child.currentWindowGlobal?.domProcess?.osPid ?? null, url: child.currentWindowGlobal?.documentURI?.spec ?? null } : null;
    })()`);
  const tab_id = () => chrome(`(async () => { const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs"); return ExtensionParent.apiManager.global.tabTracker.getId(${W}.gBrowser.selectedTab); })()`);
  const link_center = (where, frame) => {
    const code = `(win) => { const box = win.document.getElementById("target").getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; }`;
    return where === "top" ? in_selected_page(code) : evaluate_in_browsing_context(context.rdp, { context_id: frame.id, pid: frame.pid }, code);
  };

  let request_count = 0;
  // Writes one request to the module's list and waits for its reply on the module's own list.
  async function ask_module(args) {
    const id = `cm${Date.now().toString(36)}${request_count++}`;
    await set_session_value(FROM_EXTENSION, [{ v: PROTOCOL_VERSION, id, kind: "context_menu.open", args, sent_at: Date.now() }]);
    await poll_until("the module to answer the request", async () => ((await session_value(FROM_MODULE)) ?? []).some((message) => message.reply_to === id), { timeout_ms: 5000 });
    return (await session_value(FROM_MODULE)).find((message) => message.reply_to === id);
  }

  const menu_state = () =>
    chrome(`(async () => {
      const w = ${W};
      const popup = w.document.getElementById("contentAreaContextMenu");
      const g = w.gContextMenu;
      return { state: popup.state, link_url: g?.linkURL ?? null, in_frame: g?.inFrame ?? null };
    })()`);
  const close_menu = async () => {
    await chrome(`(async () => { ${W}.document.getElementById("contentAreaContextMenu").hidePopup(); })()`);
    await poll_until("the menu to close", async () => (await menu_state()).state === "closed", { timeout_ms: 3000 });
    await sleep(150);
  };
  const set_zoom = async (zoom) => {
    await chrome(`(async () => { const w = ${W}; w.ZoomManager.setZoomForBrowser(w.gBrowser.selectedBrowser, ${zoom}); })()`);
    await poll_until(`the page to lay out at zoom ${zoom}`, async () => (await in_selected_page(`(win) => win.devicePixelRatio`)) === zoom, { timeout_ms: 5000 });
    await sleep(300);
  };

  await setup("turn the module on", () => steps.turn_on_module());

  async function open_page_with_frame() {
    await open_tab(`http://127.0.0.1:${port}/outer`, { loaded: (spec) => spec.includes("/outer") });
    on_teardown(() => chrome(`(async () => { const w = ${W}; w.FullZoom.reset(w.gBrowser.selectedBrowser); })()`));
    await poll_until("the frame of another site to load in its own process", async () => {
      const frame = await frame_of_page();
      const top_pid = await chrome(`(async () => ${W}.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal?.domProcess?.osPid ?? null)()`);
      return !!frame && frame.url?.includes("/inner") && frame.pid !== null && frame.pid !== top_pid;
    }, { timeout_ms: 10000 });
    await steps.focus_page();
  }

  async function opens_over(name, where, frame, tab) {
    const point = await link_center(where, frame);
    const reply = await ask_module({ tab_id: tab, frame_id: where === "top" ? 0 : frame.id, x: point.x, y: point.y });
    expect(reply.ok === true, `${name}: the module refused: ${JSON.stringify(reply)}`);
    await poll_until(`${name}: the context menu to open`, async () => (await menu_state()).state === "open", { timeout_ms: 3000 });
    const state = await menu_state();
    expect(state.link_url === `http://example.test/${where === "top" ? "top" : "frame"}/target`, `${name}: the menu opened over ${state.link_url}`);
    expect(state.in_frame === (where !== "top"), `${name}: the menu says in_frame ${state.in_frame}`);
    await close_menu();
  }

  for (const zoom of [1, 1.5]) {
    await run_case(`context_menu.open opens the real menu over a link of the top page and of a frame of another site at zoom ${zoom}`, async () => {
      await open_page_with_frame();
      const [frame, tab] = [await frame_of_page(), await tab_id()];
      if (zoom !== 1) await set_zoom(zoom);
      await opens_over(`the top page at zoom ${zoom}`, "top", frame, tab);
      await opens_over(`the frame at zoom ${zoom}`, "frame", frame, tab);
      await close_selected_tab();
    });
  }

  await run_case("context_menu.open refuses a point outside the frame and a frame that is gone, and opens no menu", async () => {
    await open_page_with_frame();
    const [frame, tab] = [await frame_of_page(), await tab_id()];
    const refused = async (name, args, error) => {
      const reply = await ask_module({ tab_id: tab, ...args });
      expect(reply.ok === false && reply.error === error, `${name}: expected the refusal "${error}", got ${JSON.stringify(reply)}`);
      expect((await menu_state()).state === "closed", `${name}: a menu opened`);
    };
    await refused("a point past the right edge of the frame", { frame_id: frame.id, x: FRAME_BOX.width + 1, y: 10 }, "The point is outside the frame");
    await refused("a negative point", { frame_id: 0, x: -1, y: 10 }, "The point is outside the frame");
    await refused("a point past the bottom of the top page", { frame_id: 0, x: 10, y: 100000 }, "The point is outside the frame");
    await refused("a frame id that no tab holds", { frame_id: 2147483000, x: 10, y: 10 }, "The frame is gone");
    await in_selected_page(`(win) => { win.document.getElementById("cross").remove(); return true; }`);
    await poll_until("the frame to go", async () => (await frame_of_page()) === null);
    await refused("a frame that closed", { frame_id: frame.id, x: 10, y: 10 }, "The frame is gone");
    await close_selected_tab();
  });

  // The module's hints on a parent-process about: page send the same event from the page's own window, which is the call checked here. The hint pick itself runs only with the extension's sender.
  await run_case("a parent-process about: page opens the real menu over a link from its own window", async () => {
    await open_tab("about:license");
    const shown_link = `(() => { const browser = ${W}.gBrowser.selectedBrowser; const win = browser.contentWindow; return [...(browser.contentDocument?.querySelectorAll("a[href]") ?? [])].find((each) => { const box = each.getBoundingClientRect(); return box.width > 4 && box.height > 4 && box.top >= 0 && box.bottom < win.innerHeight && box.left >= 0 && box.right < win.innerWidth; }); })()`;
    await poll_until("a link of the page to show", () => chrome(`(async () => !!${shown_link})()`), { timeout_ms: 10000 });
    await sleep(300);
    const sent = await chrome(`(async () => {
      const browser = ${W}.gBrowser.selectedBrowser;
      const link = ${shown_link};
      const box = link.getBoundingClientRect();
      browser.contentWindow.synthesizeMouseEvent("contextmenu", box.left + box.width / 2, box.top + box.height / 2, { button: 2, buttons: 0, clickCount: 1, modifiers: 0 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false });
      return link.href;
    })()`);
    await poll_until("the context menu to open", async () => (await menu_state()).state === "open", { timeout_ms: 3000 });
    const state = await menu_state();
    expect(state.link_url === sent, `the menu opened over ${state.link_url}, not ${sent}`);
    await close_menu();
    await close_selected_tab();
  });
}
