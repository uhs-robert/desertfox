// The screenshot keys: pc (the visible page), pC (the full page) and ;S (one picked element), read back as pixels from the clipboard and from the saved file, zoomed and in a private window too.
// With the browser module on: pages with no content script, where the module reads the size for pC, the pages pC refuses, and a page Firefox protects, which must leave the clipboard alone.
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { make_article, module_steps } from "./browser_module_steps.mjs";

export const areas = ["hints"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const [RED, BLUE, GREEN] = ["255,0,0", "0,0,255", "0,128,0"];
const BANDS = [["red", 1500], ["blue", 4000], ["green", 500]];
const BANDS_HEIGHT = 6000;
const RESTRICTED_HOST = "restricted.desertfox.test";
const bands_page = (style = "") => `<!doctype html><title>bands</title><style>html { scrollbar-width: none } body { margin: 0; ${style} }</style>${BANDS.map(([color, height]) => `<div style="height:${height}px;background:${color}"></div>`).join("")}`;
const PAGES = {
  "/bands": bands_page(),
  "/wide": bands_page("width: 3000px"),
  // Text runs right to left, so the page scrolls into negative x. The first band of the row sits on the right.
  "/rtl": `<!doctype html><html dir="rtl"><style>html { scrollbar-width: none } body { margin: 0 }</style><div style="display:flex;width:3000px;height:300px"><div style="width:1500px;background:red"></div><div style="width:1500px;background:blue"></div></div>`,
  ...Object.fromEntries(["rl ltr", "rl rtl", "lr rtl"].map((mode) => {
    const [lines, letters] = mode.split(" ");
    return [`/vertical_${lines}_${letters}`, `<!doctype html><html dir="${letters}" style="writing-mode:vertical-${lines};scrollbar-width:none"><style>body { margin: 0 }</style>${["red", "blue"].map((color) => `<div style="width:1500px;height:2000px;background:${color}"></div>`).join("")}`];
  })),
  "/huge": `<!doctype html><style>body { margin: 0 }</style><div style="height:40000px;background:red"></div>`,
  "/article": make_article(),
  // One table of 300 x 120 px, 1200 px down. A div is no block, so the table gets the only label.
  "/block": `<!doctype html><title>block</title><style>html { scrollbar-width: none } body { margin: 0 }</style><div style="height:1200px"></div><table style="border-collapse:collapse;margin-left:40px"><tr><td style="width:300px;height:120px;padding:0;background:rgb(0,0,255)"></td></tr></table><div style="height:3000px"></div>`,
  // The same kind of table in a frame of the same site with a border and padding, so the box has to count both.
  "/framed": `<!doctype html><title>framed</title><style>html { scrollbar-width: none } body { margin: 0 }</style><div style="height:1000px"></div><iframe src="/framed_inner" style="display:block;margin-left:60px;border:5px solid red;padding:7px;background:white;width:400px;height:300px"></iframe><div style="height:3000px"></div>`,
  "/framed_inner": `<!doctype html><style>body { margin: 0 }</style><div style="height:20px"></div><table style="border-collapse:collapse;margin-left:30px"><tr><td style="width:200px;height:90px;padding:0;background:rgb(0,128,0)"></td></tr></table>`,
};

export async function run_cases(context) {
  const { run_case, setup, on_teardown, expect, poll_until, press_keys, sleep, run_line, in_background, in_active_tab, extension_id, settle_focus } = context;
  const steps = module_steps(context);
  const { chrome, open_tab, focus_page, home, in_selected_page, bar_message, close_private_windows, wait_main_window_focus } = steps;
  const server = createServer((request, response) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGES[request.url] ?? ""));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const downloads_dir = mkdtempSync(join(tmpdir(), "desertfox-screenshot-"));
  on_teardown(() => rmSync(downloads_dir, { recursive: true, force: true }));

  const READ_IMAGE = `async (blob, points) => {
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const drawing = canvas.getContext("2d");
    drawing.drawImage(bitmap, 0, 0);
    const colors = points.map(([x, y]) => [...drawing.getImageData(Math.floor(x * bitmap.width), Math.floor(y * bitmap.height), 1, 1).data].slice(0, 3).join(","));
    const colors_seen = new Set();
    if (bitmap.width * bitmap.height < 4e6) {
      const { data } = drawing.getImageData(0, 0, bitmap.width, bitmap.height);
      for (let at = 0; at < data.length && colors_seen.size < 20; at += 4) colors_seen.add(data[at] + "," + data[at + 1] + "," + data[at + 2]);
    }
    return { width: bitmap.width, height: bitmap.height, colors, colors_seen: [...colors_seen] };
  }`;
  // Each point is a share of the width and the height.
  const clipboard_image = (points) =>
    in_background(`(async () => {
      const [item] = await navigator.clipboard.read();
      if (!item?.types.includes("image/png")) return null;
      return (${READ_IMAGE})(await item.getType("image/png"), ${JSON.stringify(points)});
    })()`);
  const image_of_file = (path, points) =>
    in_background(`(async () => (${READ_IMAGE})(await (await fetch("data:image/png;base64,${readFileSync(path).toString("base64")}")).blob(), ${JSON.stringify(points)}))()`);
  const clear_clipboard = () => in_background(`navigator.clipboard.writeText("before")`);
  const clipboard_text = () => in_background(`navigator.clipboard.readText()`);
  async function copied(what, points = [[0.5, 0.5]]) {
    let image;
    await poll_until(`${what} to reach the clipboard`, async () => (image = await clipboard_image(points))?.width > 0, { timeout_ms: 8000 });
    return image;
  }
  const page_view = () => in_selected_page(`(win) => ({ width: win.innerWidth, height: win.innerHeight, scale: win.devicePixelRatio, page_width: win.document.scrollingElement.scrollWidth, page_height: win.document.scrollingElement.scrollHeight })`);
  async function open(path) {
    await open_tab(`${origin}${path}`);
    await poll_until("DesertFox to run in the page", () => in_active_tab(`typeof window.desertfox_host === "object"`));
    await focus_page();
  }
  const near = (got, wanted, what) => expect(Math.abs(got - wanted) <= 2, `${what} is ${got}, expected ${wanted}`);
  const same = (got, wanted, what) => expect(JSON.stringify(got) === JSON.stringify(wanted), `${what}: got ${JSON.stringify(got)}, expected ${JSON.stringify(wanted)}`);

  await setup("send downloads to a scratch folder", async () => {
    const prefs = `Services.prefs.setIntPref("browser.download.folderList", 2); Services.prefs.setStringPref("browser.download.dir", ${JSON.stringify(downloads_dir)}); Services.prefs.setBoolPref("browser.download.alwaysOpenPanel", false);`;
    await chrome(`(async () => { ${prefs} })()`);
    on_teardown(() => chrome(`(async () => { for (const name of ["browser.download.folderList", "browser.download.dir", "browser.download.alwaysOpenPanel"]) Services.prefs.clearUserPref(name); })()`));
  });

  await run_case("pc copies the visible page, with no which-key panel in it", async () => {
    await open("/bands");
    await clear_clipboard();
    const view = await page_view();
    await press_keys("p");
    // The panel shows before the last key.
    await sleep(context.which_key_delay_ms + 400);
    await press_keys("c");
    const image = await copied("pc");
    near(image.width, view.width * view.scale, "the width");
    near(image.height, view.height * view.scale, "the height");
    same(image.colors_seen, [RED], "the colors of the image");
  });

  await run_case("pc leaves the badge, a notice and the item box out of the image, and they show again after it", async () => {
    await open("/bands");
    await clear_clipboard();
    const layers = `(() => [...document.querySelectorAll(":root > [data-desertfox-layer]")].map((host) => getComputedStyle(host).opacity))()`;
    await poll_until("the mode badge", async () => (await in_active_tab(layers)).length > 0);
    await press_keys("pc");
    await copied("the first pc");
    await poll_until("the notice", async () => (await in_active_tab(layers)).length > 1);
    // As src/content/item/overlay.ts mounts it.
    await in_active_tab(`(() => { const host = document.createElement("div"); host.style.cssText = "all: initial; position: fixed; z-index: 2147483643;"; host.innerHTML = '<div style="position:fixed;left:50px;top:50px;width:90px;height:90px;background:lime"></div>'; document.documentElement.append(host); })()`);
    await clear_clipboard();
    await press_keys("pc");
    same((await copied("the second pc")).colors_seen, [RED], "the colors of the image");
    await poll_until("every layer to show again", async () => (await in_active_tab(layers)).every((opacity) => opacity === "1"));
  });

  await run_case("pc after a scroll copies what shows now", async () => {
    await open("/bands");
    await clear_clipboard();
    await in_selected_page(`(win) => (win.scrollTo(0, 2000), true)`);
    await press_keys("pc");
    same((await copied("pc")).colors_seen, [BLUE], "the colors of the image");
  });

  const band_points = [[0.5, 100 / BANDS_HEIGHT], [0.5, 1490 / BANDS_HEIGHT], [0.5, 1510 / BANDS_HEIGHT], [0.5, 5490 / BANDS_HEIGHT], [0.5, 5510 / BANDS_HEIGHT], [0.9, 5990 / BANDS_HEIGHT]];
  const band_colors = [RED, RED, BLUE, BLUE, GREEN, GREEN];
  await run_case("pC copies the full page from a scrolled view, and leaves the scroll", async () => {
    await open("/bands");
    await clear_clipboard();
    await in_selected_page(`(win) => (win.scrollTo(0, 2000), true)`);
    const view = await page_view();
    await press_keys("pC");
    const image = await copied("pC", band_points);
    near(image.width, view.page_width * view.scale, "the width");
    near(image.height, BANDS_HEIGHT * view.scale, "the height");
    same(image.colors, band_colors, "the bands");
    expect((await in_selected_page(`(win) => win.scrollY`)) === 2000, "the page scrolled");
  });

  await run_case("pC on a wide page and on a right-to-left page copies the part off the side", async () => {
    await open("/wide");
    await clear_clipboard();
    const view = await page_view();
    await press_keys("pC");
    near((await copied("pC")).width, 3000 * view.scale, "the width");
    await open("/rtl");
    await clear_clipboard();
    await press_keys("pC");
    const image = await copied("pC", [[0.01, 0.1], [0.49, 0.1], [0.51, 0.1], [0.99, 0.1]]);
    near(image.width, 3000 * view.scale, "the width of the right-to-left page");
    same(image.colors, [BLUE, BLUE, RED, RED], "the right-to-left page");
  });

  await run_case("pC on a vertical page copies the part past its start, in both directions", async () => {
    for (const [path, points, colors] of [
      ["/vertical_rl_ltr", [[0.99, 0.01], [0.51, 0.99], [0.49, 0.01], [0.01, 0.99]], [RED, RED, BLUE, BLUE]],
      ["/vertical_rl_rtl", [[0.99, 0.01], [0.51, 0.99], [0.49, 0.01], [0.01, 0.99]], [RED, RED, BLUE, BLUE]],
      ["/vertical_lr_rtl", [[0.01, 0.01], [0.49, 0.99], [0.51, 0.01], [0.99, 0.99]], [RED, RED, BLUE, BLUE]],
    ]) {
      await open(path);
      await clear_clipboard();
      const view = await page_view();
      await press_keys("pC");
      const image = await copied(`pC on ${path}`, points);
      near(image.width, 3000 * view.scale, `the width of ${path}`);
      near(image.height, 2000 * view.scale, `the height of ${path}`);
      same(image.colors, colors, path);
    }
  });

  await run_case("at 50 and 150 percent zoom pC has the pixels of the zoomed page", async () => {
    await open("/bands");
    await clear_clipboard();
    on_teardown(() => in_background(`browser.tabs.query({}).then((tabs) => Promise.all(tabs.filter((tab) => tab.url.startsWith("${origin}")).map((tab) => browser.tabs.setZoom(tab.id, 1))))`));
    const before = await page_view();
    for (const zoom of [0.5, 1.5]) {
      await in_background(`browser.tabs.setZoom(${zoom})`);
      await poll_until("the zoom to apply", async () => Math.abs((await page_view()).scale - before.scale * zoom) < 0.02);
      for (const keys of ["pc", "pC"]) {
        await clear_clipboard();
        await press_keys(keys);
        const image = await copied(`${keys} at ${zoom}`, band_points);
        if (keys === "pc") continue;
        near(image.height, BANDS_HEIGHT * before.scale * zoom, "the height");
        same(image.colors, band_colors, "the bands");
      }
    }
    await in_background(`browser.tabs.setZoom(1)`);
  });

  await run_case("pC on a page over the limit crops it and says so", async () => {
    await open("/huge");
    await clear_clipboard();
    await press_keys("pC");
    const image = await copied("pC", [[0.5, 0.01], [0.5, 0.999]]);
    expect(image.height <= 32766 && image.height > 32700, `the height is ${image.height}`);
    same(image.colors, [RED, RED], "the top and the bottom");
    const toast = () => in_active_tab(`[...document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent ?? "").join("")`);
    await poll_until("the cropped notice", async () => /cropped to \d+ x \d+ px/.test(await toast()));
  });

  const saved_files = () => readdirSync(downloads_dir).filter((name) => name.endsWith(".png"));
  async function saved(what, points) {
    let path;
    await poll_until(`${what} to be saved`, () => {
      const [name] = saved_files();
      path = name && join(downloads_dir, name);
      return path !== undefined && readdirSync(downloads_dir).every((other) => !other.endsWith(".part")) && readFileSync(path).length > 0;
    }, { timeout_ms: 8000 });
    // The downloads panel opens on a download and holds the focus.
    await chrome(`(async () => { ${W}.DownloadsPanel.hidePanel(); ${W}.focus(); ${W}.gBrowser.selectedBrowser.focus(); })()`);
    return { name: path.split("/").at(-1), path, image: await image_of_file(path, points) };
  }
  await run_case("the file parameter saves the PNG in the downloads folder and leaves the clipboard", async () => {
    await open("/bands");
    await clear_clipboard();
    await run_line(":screenshot --page --file");
    const { name, path, image } = await saved("the screenshot", band_points);
    expect(/^screenshot-127\.0\.0\.1-\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.png$/.test(name), `the file is ${name}`);
    same(image.colors, band_colors, "the bands");
    expect((await clipboard_text()) === "before", "the clipboard changed");
    rmSync(path);
  });

  // The labels of the hint layer, in the page and in its readable frames. Only the table is a block on these pages, so there is one.
  const HINTS_LAYER = 2147483647 - 4;
  const hint_labels = () => in_active_tab(`(() => { const host = [...document.documentElement.children].find((child) => child.getAttribute("data-desertfox-layer") === "${HINTS_LAYER}"); return [...(host?.openOrClosedShadowRoot?.querySelectorAll(".desertfox-hint") ?? [])].map((label) => label.textContent); })()`);
  async function pick_block(keys) {
    await clear_clipboard();
    await press_keys(keys);
    let labels = [];
    await poll_until("the label of the block", async () => (labels = await hint_labels()).length > 0);
    same(labels.length, 1, "the number of labels");
    await press_keys(labels[0]);
  }
  async function scrolled_to(y) {
    await in_selected_page(`(win) => (win.scrollTo(0, ${y}), true)`);
    await poll_until("the scroll", async () => (await in_selected_page(`(win) => win.scrollY`)) === y);
  }

  await run_case(";S copies exactly the box of the table, with nothing around it, from a scrolled page", async () => {
    await open("/block");
    const { scale } = await page_view();
    await scrolled_to(1000);
    await pick_block(";S");
    const image = await copied(";S");
    near(image.width, 300 * scale, "the width");
    near(image.height, 120 * scale, "the height");
    same(image.colors_seen, [BLUE], "the colors of the image");
    await poll_until("every layer to show again", async () => (await in_active_tab(`(() => [...document.querySelectorAll(":root > [data-desertfox-layer]")].every((host) => getComputedStyle(host).opacity === "1"))()`)) === true);
  });

  await run_case(";S in a frame of the same site counts the frame's border, padding and the page scroll", async () => {
    await open("/framed");
    const { scale } = await page_view();
    await scrolled_to(900);
    await pick_block(";S");
    const image = await copied(";S in a frame");
    near(image.width, 200 * scale, "the width");
    near(image.height, 90 * scale, "the height");
    same(image.colors_seen, [GREEN], "the colors of the image");
  });

  await run_case("at 150 percent zoom ;S has the size of the zoomed table", async () => {
    await open("/block");
    on_teardown(() => in_background(`browser.tabs.query({}).then((tabs) => Promise.all(tabs.filter((tab) => tab.url.startsWith("${origin}")).map((tab) => browser.tabs.setZoom(tab.id, 1))))`));
    const before = await page_view();
    await in_background(`browser.tabs.setZoom(1.5)`);
    await poll_until("the zoom to apply", async () => Math.abs((await page_view()).scale - before.scale * 1.5) < 0.02);
    await scrolled_to(1000);
    await pick_block(";S");
    const image = await copied(";S at 150 percent");
    near(image.width, 300 * before.scale * 1.5, "the width");
    near(image.height, 120 * before.scale * 1.5, "the height");
    same(image.colors_seen, [BLUE], "the colors of the image");
    await in_background(`browser.tabs.setZoom(1)`);
  });

  await run_case("the screenshot file action saves the element and leaves the clipboard", async () => {
    await open("/block");
    const { scale } = await page_view();
    await scrolled_to(1000);
    await clear_clipboard();
    await run_line(":hint --screenshot-file --blocks");
    await poll_until("the label of the block", async () => (await hint_labels()).length > 0);
    await press_keys((await hint_labels())[0]);
    const { path, image } = await saved("the element screenshot", [[0.5, 0.5]]);
    near(image.width, 300 * scale, "the width");
    near(image.height, 120 * scale, "the height");
    expect((await clipboard_text()) === "before", "the clipboard changed");
    rmSync(path);
  });

  await setup("turn the module on", async () => {
    await home("shot_module");
    await steps.turn_on_module();
  });

  await run_case("pc on about:robots copies the page", async () => {
    await home("shot_robots");
    await open_tab("about:robots");
    await focus_page();
    await clear_clipboard();
    const view = await page_view();
    await press_keys("pc");
    const image = await copied("pc");
    near(image.width, view.width * view.scale, "the width");
    near(image.height, view.height * view.scale, "the height");
    expect(image.colors_seen.length > 1, "the image is blank");
  });

  // Bands laid over the whole page, so a page of Firefox's own has a known color at each height.
  const lay_bands = () => in_selected_page(`(win) => { const { document } = win; ${JSON.stringify(BANDS)}.reduce((top, [color, height]) => { const band = document.createElement("div"); band.style.cssText = "position:absolute;left:0;width:100%;z-index:9;top:" + top + "px;height:" + height + "px;background:" + color; document.documentElement.append(band); return top + height; }, 0); return true; }`);
  async function expect_bands(what) {
    const view = await page_view();
    await clear_clipboard();
    await press_keys("pC");
    const image = await copied(what, band_points);
    near(image.width, view.page_width * view.scale, "the width");
    near(image.height, BANDS_HEIGHT * view.scale, "the height");
    same(image.colors, band_colors, "the bands");
  }
  await run_case("pC on about:robots, in the parent process, copies the part below the fold too, zoomed or not", async () => {
    await home("shot_robots_full");
    await open_tab("about:robots");
    await focus_page();
    await lay_bands();
    await expect_bands("pC on about:robots");
    on_teardown(() => in_background(`browser.tabs.query({ url: "about:robots" }).then((tabs) => Promise.all(tabs.map((tab) => browser.tabs.setZoom(tab.id, 1))))`));
    const before = await page_view();
    await in_background(`browser.tabs.setZoom(1.5)`);
    await poll_until("the zoom to apply", async () => Math.abs((await page_view()).scale - before.scale * 1.5) < 0.02);
    await expect_bands("pC on the zoomed about:robots");
    await in_background(`browser.tabs.setZoom(1)`);
  });

  await run_case("pC on a restricted host copies the full page from a scrolled view, and on a right-to-left page the part off the side", async () => {
    await home("shot_restricted");
    const prefs = ["extensions.webextensions.restrictedDomains", "network.dns.localDomains", "dom.security.https_first"];
    on_teardown(() => chrome(`(async () => { for (const name of ${JSON.stringify(prefs)}) Services.prefs.clearUserPref(name); })()`));
    await chrome(`(async () => { const { prefs } = Services; prefs.setStringPref("${prefs[0]}", prefs.getStringPref("${prefs[0]}", "") + ",${RESTRICTED_HOST}"); prefs.setStringPref("${prefs[1]}", "${RESTRICTED_HOST}"); prefs.setBoolPref("${prefs[2]}", false); })()`);
    const restricted = `http://${RESTRICTED_HOST}:${server.address().port}`;
    await open_tab(`${restricted}/bands`, { loaded: (spec) => spec.startsWith(restricted) });
    await focus_page();
    expect((await in_selected_page(`(win) => win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`)) === false, "DesertFox's content script runs on the restricted host");
    await in_selected_page(`(win) => (win.scrollTo(0, 2000), true)`);
    await expect_bands("pC on the restricted host");
    expect((await in_selected_page(`(win) => win.scrollY`)) === 2000, "the page scrolled");
    await open_tab(`${restricted}/rtl`, { loaded: (spec) => spec === `${restricted}/rtl` });
    await focus_page();
    await clear_clipboard();
    await press_keys("pC");
    same((await copied("pC", [[0.01, 0.1], [0.49, 0.1], [0.51, 0.1], [0.99, 0.1]])).colors, [BLUE, BLUE, RED, RED], "the right-to-left page");
  });

  for (const [name, url] of [["the saved logins", "about:logins"], ["an address of an account host", "https://accounts.firefox.com:1/"]]) {
    await run_case(`pC on ${name} is refused and copies nothing, and pc works`, async () => {
      await home(`shot_${name.replace(/\W+/g, "_")}`);
      await open_tab(url, { loaded: (spec) => spec === url });
      // about:logins focuses its search box after its first draw, in a shadow root that focus_page does not reach.
      if (url === "about:logins") {
        await sleep(500);
        await press_keys("-k", "Escape");
      }
      await focus_page();
      await clear_clipboard();
      await press_keys("pC");
      await poll_until("the notice", async () => /no full-page screenshot of this page/.test((await bar_message()) ?? ""), { timeout_ms: 8000 });
      expect((await clipboard_text()) === "before", "the clipboard changed");
      await press_keys("pc");
      await copied("pc");
    });
  }

  for (const [name, url] of [["Reader View", `about:reader?url=${encodeURIComponent(`${origin}/article`)}`], ["view-source:", `view-source:${origin}/article`]]) {
    await run_case(`pc and pC on ${name} copy the page`, async () => {
      await home(`shot_${name.replace(/\W+/g, "_")}`);
      await open_tab(url);
      await poll_until("the page to be filled", async () => (await in_selected_page(`(win) => win.document.body.textContent.length`)) > 1000);
      await focus_page();
      await sleep(500);
      const view = await page_view();
      await clear_clipboard();
      await press_keys("pc");
      const part = await copied("pc");
      near(part.height, view.height * view.scale, "the height of the visible part");
      expect(part.colors_seen.length > 1, "the visible part is blank");
      await clear_clipboard();
      await press_keys("pC");
      const image = await copied("pC");
      near(image.height, view.page_height * view.scale, "the height of the page");
    });
  }

  await run_case("pc and pC on about:preferences show a notice and copy nothing", async () => {
    await home("shot_prefs");
    await open_tab("about:preferences");
    for (const keys of ["pc", "pC"]) {
      await focus_page();
      await clear_clipboard();
      await press_keys(keys);
      await poll_until(`the notice of ${keys}`, async () => /no add-on capture/.test((await bar_message()) ?? ""), { timeout_ms: 8000 });
      expect((await clipboard_text()) === "before", `${keys} changed the clipboard`);
      await poll_until("the notice to go", async () => !/no add-on capture/.test((await bar_message()) ?? ""), { timeout_ms: 8000 });
    }
  });

  await run_case("in a private window the file is saved as a private download", async () => {
    const private_access = () => chrome(`(async () => WebExtensionPolicy.getByID("${extension_id}").privateBrowsingAllowed)()`);
    const set_private_access = (allowed) =>
      chrome(`(async () => {
        const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
        const { extension } = WebExtensionPolicy.getByID("${extension_id}");
        const change = { permissions: ["internal:privateBrowsingAllowed"], origins: [] };
        await (${allowed} ? ExtensionPermissions.add("${extension_id}", change, extension) : ExtensionPermissions.remove("${extension_id}", change, extension));
      })()`);
    await home("shot_private_home");
    const access_before = await private_access();
    on_teardown(() => wait_main_window_focus());
    on_teardown(() => set_private_access(access_before));
    on_teardown(close_private_windows);
    await set_private_access(true);
    await poll_until("DesertFox to gain private window access", async () => (await private_access()) === true);
    for (const name of saved_files()) rmSync(join(downloads_dir, name));
    const mark = context.events.length;
    const tab_id = await in_background(`browser.windows.create({ url: ${JSON.stringify(context.url_of("page", "shot_private"))}, incognito: true }).then((win) => win.tabs[0].id)`);
    await context.wait_event(mark, (event) => event.type === "tree_read" && event.page_id === "shot_private", "content script ready in the private window", 8000);
    await settle_focus({ tab_id, keys_page_id: "shot_private" });
    await clear_clipboard();
    await press_keys("pc");
    await copied("pc in the private window");
    await run_line(":screenshot --file");
    const { path } = await saved("the private screenshot", [[0.5, 0.5]]);
    expect(existsSync(path), "no file");
    const counts = await chrome(`(async () => {
      const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
      const count = async (type) => (await (await Downloads.getList(type)).getAll()).filter((download) => download.target.path === ${JSON.stringify(path)}).length;
      return { public: await count(Downloads.PUBLIC), private: await count(Downloads.PRIVATE) };
    })()`);
    same(counts, { public: 0, private: 1 }, "the download lists");
  });
}
