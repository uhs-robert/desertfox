// The new tab page widgets: the analog clock and the date.
// It swaps the config and reloads. The reload once hung when this file ran last; that did not reproduce in one filtered run with this file last. Shots go to DESERTFOX_SHOT_DIR when it is set.
import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluate_in_background } from "./rdp.mjs";
import { SCHEMES, reticle_steps } from "./reticle_steps.mjs";

const test_config_dir = join(dirname(fileURLToPath(import.meta.url)), "config");
const NEWTAB_VIEW = `(browser.extension.getViews({ type: "tab" }).find((view) => view.location.pathname === "/newtab.html"))`;

export const areas = ["newtab", "config"];

export async function run_cases({ config_dir, load_config_dir, take_shot, run_case, expect, poll_until, press_keys, wait_view_takes_keys, wait_cmdline, close_cmdline, open_page, url_of, rdp, extension_id }) {
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;
  const in_background = (script) => evaluate_in_background(rdp, extension_id, script);

  const open_new_tab = async (selector) => {
    await in_background(`browser.tabs.create({ url: browser.runtime.getURL("newtab.html") })`);
    return poll_until(`the new tab page to render ${selector}`, () => in_background(`!!${NEWTAB_VIEW}?.document.querySelector(${JSON.stringify(selector)})`).catch(() => false), { timeout_ms: 10000 }).then(() => true, () => false);
  };
  const close_new_tabs = () => in_background(`(async () => { for (const tab of await browser.tabs.query({})) if (tab.url.endsWith("/newtab.html")) await browser.tabs.remove(tab.id); })()`);
  const parts_of_page = () => in_background(`(() => { const page = ${NEWTAB_VIEW}.document; return { clock: !!page.querySelector("svg.clock"), ticks: page.querySelectorAll("svg.clock line").length, second_hand: page.querySelector("svg.clock .second")?.style.transform ?? "", date: page.querySelector(".date")?.textContent ?? "" }; })()`);

  const reticle = reticle_steps({ rdp, extension_id }, NEWTAB_VIEW);
  let cases_passed = false;
  try {

    const hidden_config = mkdtempSync(join(tmpdir(), "desertfox-widgets-"));
    cpSync(test_config_dir, hidden_config, { recursive: true });
    writeFileSync(join(hidden_config, "settings.toml"), "newtab_clock = false\n");
    await close_new_tabs();
    // load_config_dir types ,r, so a normal page must hold the keys.
    await open_page("page", "widgets_config", { new_tab: true });
    await load_config_dir(hidden_config);

    // Cards: links, recent tabs, bookmarks, closed tabs and top sites, all turned on here because the defaults show none of them. The cache is seeded for one site, so the shot shows an icon tile beside letter tiles.
    const cards_config = mkdtempSync(join(tmpdir(), "desertfox-cards-"));
    cpSync(test_config_dir, cards_config, { recursive: true });
    const links = ["Docs", "Mail", "News"].map((name) => `[[newtab_links]]\nlabel = "${name}"\nurl = "https://${name.toLowerCase()}.example.org/"\ngroup = "Pinned"\n`).join("\n");
    writeFileSync(join(cards_config, "settings.toml"), `newtab_weather = false\nnewtab_recent_tabs = true\nnewtab_recent_tabs_max = 4\nnewtab_bookmarks = true\nnewtab_bookmarks_max = 4\nnewtab_closed_tabs = true\nnewtab_closed_tabs_max = 4\nnewtab_top_sites = true\nnewtab_top_sites_max = 4\n\n${links}`);
    await close_new_tabs();
    await open_page("page", "cards_a", { new_tab: true });
    await open_page("page", "cards_b", { new_tab: true });
    await load_config_dir(cards_config);
    const dot = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><rect width='16' height='16' rx='3' fill='%23c0392b'/></svg>";
    await in_background(`(async () => { for (const [title, host] of [["Firefox source docs", "firefox-source-docs.mozilla.org"], ["A long bookmark title that cannot fit on one line of a card", "example.net"], ["Arch wiki", "wiki.archlinux.org"], ["Hacker News", "news.ycombinator.com"], ["Rust reference", "doc.rust-lang.org"]]) await browser.bookmarks.create({ title, url: "https://" + host + "/" }); await browser.storage.local.set({ favicon_cache: [{ host: "doc.rust-lang.org", icon: ${JSON.stringify(dot)}, source: "seed" }] }); })()`);

    await run_case("recent tabs, bookmarks and links are cards with one anchor each, and f labels one per card", async () => {
      // The lists need a closed web tab and a visit, which no earlier piece is guaranteed to leave. It is not on localhost, so the favicon case below is not throttled.
      const seed_url = url_of("iconed_card", "cards_seed");
      await in_background(`(async () => { const tab = await browser.tabs.create({ url: ${JSON.stringify(seed_url)}, active: false }); await new Promise((done) => setTimeout(done, 1500)); await browser.tabs.remove(tab.id); })()`);
      expect(await open_new_tab(".tiles .tile"), "no card rendered");
      await poll_until("the cards to render", async () => (await in_background(`${NEWTAB_VIEW}.document.querySelectorAll(".tiles .tile").length`)) >= 8);
      const shape = await in_background(`(() => { const page = ${NEWTAB_VIEW}.document; const cards = [...page.querySelectorAll(".tiles .tile")]; return { cards: cards.length, nested_anchors: cards.filter((card) => card.querySelector("a")).length, letters: page.querySelectorAll(".tile-letter").length, images: page.querySelectorAll("img.tile-icon").length, sites: cards.every((card) => card.querySelector(".tile-site")?.textContent) }; })()`);
      expect(shape.nested_anchors === 0 && shape.sites, `a card holds a nested anchor or has no site: ${JSON.stringify(shape)}`);
      expect(shape.images >= 1 && shape.letters >= 1, `expected an icon and letter tiles: ${JSON.stringify(shape)}`);
      if (shot_dir) await take_shot(`${shot_dir}/newtab-cards.png`);
      // Closed tabs and top sites read history and sessions, so their lists arrive after the first cards: label only once both headings show.
      await poll_until("the closed and top lists to render", async () => { const shown = await in_background(`[...${NEWTAB_VIEW}.document.querySelectorAll(".lists h4")].map((heading) => heading.textContent)`); return shown.includes("Recently closed") && shown.includes("Top sites"); }, { timeout_ms: 10000 });
      // The content script starts after the cards render, so wait for it to read the tree before the key.
      await poll_until("the key handler to start on the new tab page", async () => await in_background(`${NEWTAB_VIEW}.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`).catch(() => false));
      const tile_count = () => in_background(`${NEWTAB_VIEW}.document.querySelectorAll(".tiles .tile").length`);
      const labels = () => in_background(`(() => { const doc = ${NEWTAB_VIEW}.document; return [...doc.documentElement.children].reduce((sum, child) => sum + (child.openOrClosedShadowRoot?.querySelectorAll(".desertfox-hint").length ?? 0), 0); })()`);
      // Its reads only feed failure messages. Positions are "top/left", so a missing label points at the card it skipped and the window and lists box show a clip.
      const read_layout = () => label_layout().catch((read_error) => read_error.message);
      const label_layout = () => in_background(`(() => { const view = ${NEWTAB_VIEW}; const doc = view.document; const lists = doc.querySelector(".lists"); const place = (node) => { const box = node.getBoundingClientRect(); return Math.round(box.top) + "/" + Math.round(box.left); }; return { window: view.innerWidth + "x" + view.innerHeight, lists_top_bottom: lists && [lists.getBoundingClientRect().top, lists.getBoundingClientRect().bottom].map(Math.round), lists_scroll_client: lists && [lists.scrollHeight, lists.clientHeight], cards: [...doc.querySelectorAll(".tiles .tile")].map(place), labels: [...doc.documentElement.children].flatMap((child) => [...(child.openOrClosedShadowRoot?.querySelectorAll(".desertfox-hint") ?? [])].map(place)) }; })()`);
      // A settings write redraws the page and swaps its whole tree, and the labels of a page that is still settling can miss cards. So `f` waits for the same tiles node, count and window size on two reads in a row.
      // The first read of a tiles node answers "new", so a swapped-in page starts the count again.
      // Hints skip a card that the lists box clips, so a clipped box answers "clipped" and never counts as settled. The case assumes the lists box fits all its cards, which the at most 19 cards of a full run do in the test window (recent 4, bookmarks 4, closed 4, top sites 4, links 3).
      // The 1 px allowance covers rounding: scrollHeight and clientHeight round the same fractional height on their own.
      const tiles_state = () => in_background(`(() => { const view = ${NEWTAB_VIEW}; const tiles = view.document.querySelector(".tiles"); if (!tiles) return "none"; const fresh = !tiles.read_by_test; tiles.read_by_test = true; const lists = tiles.closest(".lists"); if (lists && lists.scrollHeight > lists.clientHeight + 1) return "clipped"; return fresh ? "new" : tiles.querySelectorAll(".tile").length + " " + view.innerWidth + "x" + view.innerHeight; })()`);
      let previous = "";
      try {
        await poll_until("the tiles node, count and window size to stop changing with no card clipped", async () => {
          const now = await tiles_state();
          const same = now === previous && !["new", "none", "clipped"].includes(now);
          previous = now;
          return same;
        }, { timeout_ms: 10000, step_ms: 150 });
      } catch (error) {
        throw new Error(`${error.message}: the last read was ${JSON.stringify(previous)}. Layout now: ${JSON.stringify(await read_layout())}`);
      }
      const cards_now = await tile_count();
      // The page renders in about 100 ms, when it can still drop a key.
      await wait_view_takes_keys("newtab.html");
      await press_keys("f");
      // Read at once, while a brief clip during the scan can still show. The read after a timeout comes seconds later.
      const layout_at_f = await read_layout();
      // One label per card, plus the four built-in links and the command line hint.
      let last_labels;
      let last_tiles;
      try {
        await poll_until(`${cards_now + 5} hint labels, one per card`, async () => ((last_labels = await labels()), (last_tiles = await tile_count()), last_labels === last_tiles + 5));
      } catch (error) {
        throw new Error(`${error.message}: the last read found ${last_labels} labels and ${last_tiles} tiles, so ${last_tiles + 5} labels were expected. Layout right after f: ${JSON.stringify(layout_at_f)}. Layout now: ${JSON.stringify(await read_layout())}`);
      }
      await press_keys("-k", "Escape");
    });

    // The real save path: a page with its own favicon is visited, the background redraws the icon Firefox hands it, and the new tab page shows the 32x32 copy. The host is `localhost`, which no other piece visits, so no earlier visit can throttle or hide the save, and nothing else needs clearing.
    await run_case("a visited page's favicon is saved as a 32x32 PNG and its card shows it", async () => {
      await close_new_tabs();
      const page_url = url_of("iconed_card", "cards_icon").replace("127.0.0.1", "localhost");
      expect(page_url.includes("localhost"), `the page address held no 127.0.0.1: ${page_url}`);
      const entry_script = `browser.storage.local.get("favicon_cache").then(async (found) => { const entry = (found.favicon_cache ?? []).find((item) => item.host === "localhost"); if (!entry) return null; const image = new Image(); image.src = entry.icon; await image.decode(); return { icon: entry.icon, width: image.naturalWidth, height: image.naturalHeight }; })`;
      await in_background(`browser.storage.local.get("favicon_cache").then((found) => browser.storage.local.set({ favicon_cache: (found.favicon_cache ?? []).filter((item) => item.host !== "localhost") }))`);
      await in_background(`browser.tabs.create({ url: ${JSON.stringify(page_url)}, active: true })`);
      await poll_until("the background to save the icon", async () => (await in_background(entry_script).catch(() => null)) !== null, { timeout_ms: 15000 });
      const saved = await in_background(entry_script);
      expect(saved.icon.startsWith("data:image/png;base64,") && saved.width === 32 && saved.height === 32, `the saved icon was not a 32x32 PNG: ${saved.icon.slice(0, 40)} ${saved.width}x${saved.height}`);
      expect(await open_new_tab(".tiles .tile"), "no card rendered");
      const shown = await in_background(`[...${NEWTAB_VIEW}.document.querySelectorAll(".tiles .tile")].filter((card) => card.querySelector(".tile-site")?.textContent === "localhost").map((card) => card.querySelector("img.tile-icon")?.getAttribute("src"))`);
      expect(shown.includes(saved.icon), `no card for localhost showed the saved icon: ${JSON.stringify(shown)}`);
    });

    // Closed tabs and top sites are on in the cards config above. A page is visited then closed, so both lists hold its host. The hint button is one more hint target.
    await run_case("closed tabs and top sites show as cards, and the command line hint opens the line", async () => {
      await close_new_tabs();
      const page_url = url_of("iconed_card", "cards_closed").replace("127.0.0.1", "localhost");
      await in_background(`(async () => { const tab = await browser.tabs.create({ url: ${JSON.stringify(page_url)}, active: false }); await new Promise((done) => setTimeout(done, 1500)); await browser.tabs.remove(tab.id); })()`);
      expect(await open_new_tab(".tiles .tile"), "no card rendered");
      const headings = () => in_background(`[...${NEWTAB_VIEW}.document.querySelectorAll(".lists h4")].map((heading) => heading.textContent)`);
      await poll_until("the closed and top lists to render", async () => { const shown = await headings(); return shown.includes("Recently closed") && shown.includes("Top sites"); }, { timeout_ms: 10000 });
      const hosts = await in_background(`[...${NEWTAB_VIEW}.document.querySelectorAll(".lists section")].filter((section) => ["Recently closed", "Top sites"].includes(section.querySelector("h4")?.textContent)).map((section) => [...section.querySelectorAll(".tile .tile-site")].map((site) => site.textContent))`);
      expect(hosts.every((list) => list.includes("localhost")), `localhost missing from the closed or top list: ${JSON.stringify(hosts)}`);
      const hint = await in_background(`(() => { const hint = ${NEWTAB_VIEW}.document.querySelector("button.command-hint"); return hint ? hint.textContent : null; })()`);
      expect(hint === "press : for the command line", `the hint text was ${hint}`);
      // The theme sheet applies its light set under a prefers-color-scheme media rule, and the test Firefox reports light. The shots rewrite that rule on this page, never the machine's scheme: never true for dark, always true for light.
      const settle_paint = () => new Promise((done) => setTimeout(done, 700));
      const set_light_rule = (from, to) => in_background(`[...${NEWTAB_VIEW}.document.querySelectorAll("style")].filter((sheet) => sheet.textContent.includes(${JSON.stringify(from)})).map((sheet) => (sheet.textContent = sheet.textContent.replaceAll(${JSON.stringify(from)}, ${JSON.stringify(to)}))).length`);
      if (shot_dir) {
        expect((await set_light_rule("@media (prefers-color-scheme: light)", "@media not all")) > 0, "no style sheet held the light rule");
        await settle_paint();
        await take_shot(`${shot_dir}/newtab-closed-top-dark.png`);
        await set_light_rule("@media not all", "@media all");
        await settle_paint();
        await take_shot(`${shot_dir}/newtab-closed-top-light.png`);
      }
      await in_background(`${NEWTAB_VIEW}.document.querySelector("button.command-hint").click()`);
      await wait_cmdline((line) => line.ready, "the command line to open from the hint");
      await close_cmdline();
    });

    // The Reticle style on the cards config above: the reveal plays once per load, a redraw plays nothing, and reduced motion plays none.
    // The settings go through a new tab page that is open, and the page is then read on a fresh load of it.
    const fresh_tab_in = async (scheme) => {
      await close_new_tabs();
      expect(await open_new_tab(".tiles .tile"), "no card rendered");
      await reticle.use_case(scheme);
      await close_new_tabs();
      expect(await open_new_tab(".tiles .tile"), "no card rendered after the scheme changed");
    };
    // The animation a card's rules give it now: the reveal for a marked box, none for the rest or under reduced motion.
    const card_animation = (selector) => in_background(`getComputedStyle(${NEWTAB_VIEW}.document.querySelector(${JSON.stringify(selector)})).animationName`);
    const marked = () => in_background(`${NEWTAB_VIEW}.document.querySelectorAll("[data-lock-on]").length`);
    await run_case("the page reveals the cards in view once per load, and a redraw plays nothing", async () => {
      await fresh_tab_in("dark");
      await poll_until("the cards in view to be marked", async () => (await marked()) > 0, { timeout_ms: 5000 });
      const brackets = await in_background(`getComputedStyle(${NEWTAB_VIEW}.document.querySelector(".tiles .tile"), "::after").content`);
      expect(brackets === '""', `a card had no bracket layer: ${brackets}`);
      expect(await card_animation("[data-lock-on]") === "reticle-lock-on-frame", `a marked card had the animation ${await card_animation("[data-lock-on]")}`);
      await reticle.send_setting("newtab_date", false);
      await poll_until("the redraw to drop the date", async () => !(await in_background(`!!${NEWTAB_VIEW}.document.querySelector(".date")`)), { timeout_ms: 5000 });
      expect(await marked() === 0, `a redraw left ${await marked()} marked boxes`);
      expect(await card_animation(".tiles .tile") === "none", `a redrawn card was given the reveal: ${await card_animation(".tiles .tile")}`);
    });
    await run_case("the page plays no reveal under reduced motion", async () => {
      await reticle.reduce_motion(true);
      try {
        await fresh_tab_in("dark");
        await poll_until("the cards in view to be marked", async () => (await marked()) > 0, { timeout_ms: 5000 });
        expect(await card_animation("[data-lock-on]") === "none", `a marked card was given the reveal under reduced motion: ${await card_animation("[data-lock-on]")}`);
      } finally {
        await reticle.reduce_motion(false);
      }
    });
    // The shot cases save images and assert nothing else, so without the folder they do not run, and this line says so.
    if (shot_dir) {
      for (const scheme of SCHEMES) {
        await run_case(`new tab shots in the ${scheme} scheme`, async () => {
          await fresh_tab_in(scheme);
          await reticle.send_setting("newtab_date", true);
          await new Promise((done) => setTimeout(done, 1500));
          await take_shot(`${shot_dir}/newtab-analog-${scheme}.png`);
          await reticle.send_setting("newtab_clock", "digital");
          await new Promise((done) => setTimeout(done, 900));
          await take_shot(`${shot_dir}/newtab-digital-${scheme}.png`);
          await reticle.send_setting("newtab_clock", "analog");
        });
      }
      await run_case("new tab shot: reduced motion", async () => {
        await reticle.reduce_motion(true);
        try {
          await fresh_tab_in("dark");
          await new Promise((done) => setTimeout(done, 400));
          await take_shot(`${shot_dir}/newtab-analog-dark-reduced.png`);
        } finally {
          await reticle.reduce_motion(false);
        }
      });
    }
    cases_passed = true;
  } finally {
    // `finish` sends its theme reset through a new tab page's view, so it runs while one is open. A failed reset is thrown only when the cases passed, so it never replaces the failure already in flight, and the rest of the cleanup runs either way.
    let reset_error;
    await open_new_tab(".tiles .tile").catch(() => false);
    await reticle.finish().catch((error) => { reset_error = error; });
    await close_new_tabs().catch(() => undefined);
    await in_background(`(async () => { await browser.storage.local.remove("favicon_cache"); for (const host of ["firefox-source-docs.mozilla.org", "example.net", "wiki.archlinux.org", "news.ycombinator.com", "doc.rust-lang.org"]) for (const mark of await browser.bookmarks.search({ url: "https://" + host + "/" })) await browser.bookmarks.remove(mark.id); })()`).catch(() => undefined);
    await open_page("page", "widgets_restore", { new_tab: true });
    await load_config_dir(config_dir);
    if (reset_error && cases_passed) throw reset_error;
  }
}
