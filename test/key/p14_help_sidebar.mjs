// Key test cases of the help sidebar groups. run.mjs calls run_cases with its helpers.
// Set DESERTFOX_SHOT_DIR to save a shot of the sidebar with Commands open and one with Quick Start open, and the Reticle shots: Home, Commands and the narrow drawer (closed, mid-open, open) in Classic and Reticle, dark and light, plus a reduced-motion run.
import { evaluate_in_background } from "./rdp.mjs";
import { LOOK_CASES, reticle_steps } from "./reticle_steps.mjs";

export const areas = ["help"];

export async function run_cases({ run_case, press_keys, poll_until, rdp, extension_id, take_shot, expect, sleep, on_teardown }) {
  const view = `(browser.extension.getViews({ type: "tab" }).find((candidate) => candidate.location.pathname === "/home.html"))`;
  const in_help = (code) => evaluate_in_background(rdp, extension_id, `(() => { const view = ${view}; ${code} })()`);
  const close_help_tabs = () => evaluate_in_background(rdp, extension_id, `(async () => { for (const tab of await browser.tabs.query({})) if (tab.url.includes("/home.html")) await browser.tabs.remove(tab.id); })()`);
  const group_state = (page_title) => in_help(`
    const row = [...view.document.querySelectorAll(".desertfox-help-nav-row")].find((candidate) => candidate.querySelector("a").textContent === ${JSON.stringify(page_title)});
    const list = row.nextElementSibling;
    return { open: !list.hidden, expanded: row.querySelector("button").getAttribute("aria-expanded"), links: list.children.length };
  `);
  const click = (selector_code) => in_help(`${selector_code}.click();`);
  // Two frames later, a rebuild that a click queued has run, so a value that should have been kept can be read.
  const after_render = () => evaluate_in_background(rdp, extension_id, `(async () => { const view = ${view}; await new Promise((resolve) => view.requestAnimationFrame(() => view.requestAnimationFrame(resolve))); })()`);
  const shot = async (name) => {
    if (!process.env.DESERTFOX_SHOT_DIR) return;
    await sleep(300);
    await take_shot(`${process.env.DESERTFOX_SHOT_DIR}/${name}.png`);
  };

  await run_case("help sidebar: a menu entry opens its group and a child link scrolls to its section", async () => {
    await close_help_tabs();
    await press_keys(",h");
    await poll_until("the help page to render", () => in_help(`return !!view && !!view.document.querySelector("h1");`).catch(() => false), { timeout_ms: 10000 });

    const entry = (title) => `[...view.document.querySelectorAll(".desertfox-help-nav-row a")].find((link) => link.textContent === ${JSON.stringify(title)})`;
    await click(entry("Commands"));
    await poll_until("the Commands group to open", async () => (await group_state("Commands")).open);
    const commands = await group_state("Commands");
    expect(commands.open && commands.expanded === "true" && commands.links > 10, `the Commands group after the click was ${JSON.stringify(commands)}`);
    const settings = await group_state("Settings");
    expect(!settings.open, "the Settings group stayed open on the Commands page");
    await shot("help-sidebar-commands");

    await click(`view.document.querySelector(".desertfox-help-sections:not([hidden]) a[href$='/tab']")`);
    await poll_until("the tab group heading to take the focus and scroll into place", async () => (await in_help(`return view.scrollY > 0 && view.document.activeElement === view.document.getElementById("commands-tab");`)) === true);
    const at_tab = await in_help(`const heading = view.document.getElementById("commands-tab"); return { y: view.scrollY, top: Math.round(heading.getBoundingClientRect().top), focused: view.document.activeElement === heading };`);
    expect(at_tab.y > 0 && at_tab.top < 200 && at_tab.focused, `the tab group heading was not reached: ${JSON.stringify(at_tab)}`);

    await click(entry("Quick Start"));
    await poll_until("the Quick Start group to open", async () => (await group_state("Quick Start")).open);
    // A short window makes the sidebar overflow. The rule sits in a style element because a rebuild drops inline styles.
    const scrolled = await in_help(`const style = view.document.createElement("style"); style.id = "scroll-case"; style.textContent = ".desertfox-help-sidebar { height: 200px !important; }"; view.document.head.append(style); const bar = view.document.querySelector(".desertfox-help-sidebar"); bar.scrollTop = 60; return bar.scrollTop;`);
    expect(scrolled > 0, `the sidebar did not scroll: ${scrolled}`);
    await click(`view.document.querySelector(".desertfox-help-sections:not([hidden]) a")`);
    await after_render();
    const kept = await in_help(`return view.document.querySelector(".desertfox-help-sidebar").scrollTop;`);
    expect(kept === scrolled, `the sidebar scroll went from ${scrolled} to ${kept} after a section link`);
    await in_help(`view.document.getElementById("scroll-case").remove();`);
    const quick_start = await group_state("Quick Start");
    expect(quick_start.open && quick_start.expanded === "true" && quick_start.links > 0, `the Quick Start group after the click was ${JSON.stringify(quick_start)}`);
    expect(!(await group_state("Commands")).open, "the Commands group stayed open on the Quick Start page");
    await shot("help-sidebar-quick-start");

    await click(`view.document.querySelector(".desertfox-help-nav-row button[aria-expanded='false']")`);
    await poll_until("the Settings group to open", async () => (await group_state("Settings")).open).catch(() => undefined);
    expect((await group_state("Settings")).open, "the Settings chevron did not open its group");
    expect((await group_state("Quick Start")).open, "opening Settings closed the Quick Start group");
    await close_help_tabs();
  });

  // The narrow drawer runs in a frame of 380 px, because a key test cannot resize the window. The frame is a second copy of the help page, so its media queries read its own width.
  const FRAME = `view.document.querySelector("#narrow-frame").contentWindow`;
  const in_frame = (code) => in_help(`const frame = ${FRAME}; ${code}`);
  const open_help_tab = async () => {
    await close_help_tabs();
    await evaluate_in_background(rdp, extension_id, `browser.tabs.create({ url: browser.runtime.getURL("home.html"), active: true }).then(() => true)`);
    await poll_until("the help page to render", () => in_help(`return !!view && !!view.document.querySelector("h1");`).catch(() => false), { timeout_ms: 10000 });
  };
  const open_narrow_frame = async (look) => {
    await in_help(`view.document.querySelector("#narrow-frame")?.remove(); const frame = view.document.createElement("iframe"); frame.id = "narrow-frame"; frame.src = "home.html"; frame.style.cssText = "position:fixed;top:0;left:0;width:380px;height:100vh;border:0;z-index:99"; view.document.body.append(frame);`);
    await poll_until("the narrow frame to draw its drawer in the " + look + " look", () => in_frame(`return !!frame.document.querySelector(".desertfox-help-sidebar") && frame.document.documentElement.getAttribute("data-look") === ${JSON.stringify(look === "reticle" ? "reticle" : null)};`).catch(() => false), { timeout_ms: 10000 });
  };
  const drawer_state = () => in_frame(`
    const bar = frame.document.querySelector(".desertfox-help-sidebar");
    const style = frame.getComputedStyle(bar);
    const link = bar.querySelector("a");
    link.focus({ preventScroll: true });
    const reaches_focus = frame.document.activeElement === link;
    link.blur();
    return { open: !!frame.document.querySelector(".desertfox-help-drawer-open"), visibility: style.visibility, left: Math.round(bar.getBoundingClientRect().left), glow: bar.hasAttribute("data-opening"), moving: bar.getAnimations().length, reaches_focus };
  `);
  const toggle = () => in_frame(`frame.document.querySelector(".desertfox-help-menu-toggle").click();`);
  const open_transition = () => in_frame(`return frame.getComputedStyle(frame.document.querySelector(".desertfox-help-sidebar")).transitionDuration;`);
  const settled = (what, wanted) => poll_until(`the drawer to be ${what}`, async () => { const state = await drawer_state(); return state.open === wanted && state.moving === 0; }, { timeout_ms: 4000 });
  // Holds each running animation of the frame part way, so a shot shows the same frame every run. A slide stops at 12 percent of its time, where the ease-out curve is about a third of the way, and the edge glow at 130 ms.
  const hold_mid_animation = () => in_frame(`for (const animation of frame.document.getAnimations()) { animation.pause(); animation.currentTime = animation.transitionProperty ? animation.effect.getComputedTiming().duration * 0.12 : 130; }`);
  const release_animations = () => in_frame(`for (const animation of frame.document.getAnimations()) animation.finish();`);
  const reticle = reticle_steps({ rdp, extension_id, poll_until }, view);
  on_teardown(async () => {
    await reticle.finish();
    await close_help_tabs();
  });

  // The Commands page holds the most boxes, so it shows what the bracket layers and fonts cost. The look attribute is flipped on the live page, which restyles every box and lays them out again; the median of five runs is logged.
  await run_case("Commands page: the Reticle look restyles and repaints the page in about the time Classic takes", async () => {
    await open_help_tab();
    await in_help(`view.location.hash = "#/commands";`);
    await poll_until("the Commands page", () => in_help(`return !!view.document.querySelector(".desertfox-help-command");`), { timeout_ms: 8000 });
    await reticle.use_case("classic", "dark");
    const measure = (look) => evaluate_in_background(rdp, extension_id, `(async () => {
      const view = ${view};
      const root = view.document.documentElement;
      const runs = [];
      for (let run = 0; run < 5; run++) {
        root.removeAttribute("data-look");
        await new Promise((done) => view.requestAnimationFrame(() => view.requestAnimationFrame(done)));
        const start = view.performance.now();
        if (${JSON.stringify(look)} === "reticle") root.setAttribute("data-look", "reticle");
        view.document.body.getBoundingClientRect();
        await new Promise((done) => view.requestAnimationFrame(() => view.requestAnimationFrame(done)));
        runs.push(view.performance.now() - start);
      }
      return { boxes: view.document.querySelectorAll(".desertfox-help-command").length, median_ms: Math.round(runs.sort((a, b) => a - b)[2]) };
    })()`);
    const classic = await measure("classic");
    const reticle_look = await measure("reticle");
    console.log(`RETICLE_MEASURE commands page: ${classic.boxes} boxes, classic ${classic.median_ms} ms, reticle ${reticle_look.median_ms} ms`);
    expect(reticle_look.median_ms < classic.median_ms + 400, `the Reticle look took ${reticle_look.median_ms} ms against ${classic.median_ms} ms`);
  });

  await run_case("help drawer: Classic slides in 150 ms and Reticle in 260 ms, closes with hidden links, and ends right after a fast double toggle", async () => {
    await open_help_tab();
    const durations = {};
    for (const look of ["classic", "reticle"]) {
      await reticle.use_case(look, "dark");
      await open_narrow_frame(look);
      const closed = await drawer_state();
      expect(!closed.open && closed.visibility === "hidden" && closed.left < 0 && closed.moving === 0 && !closed.reaches_focus && !closed.glow, `the ${look} drawer at page load was ${JSON.stringify(closed)}`);
      await toggle();
      durations[look] = await open_transition();
      const opening = await drawer_state();
      expect(opening.open && opening.visibility === "visible", `the ${look} drawer did not open at once: ${JSON.stringify(opening)}`);
      expect(opening.glow, `the ${look} drawer did not carry the glow flag after the open click`);
      await settled("open", true);
      const open = await drawer_state();
      expect(open.left === 0 && open.visibility === "visible", `the ${look} drawer after the slide was ${JSON.stringify(open)}`);
      await poll_until("the glow flag to end", async () => !(await drawer_state()).glow, { timeout_ms: 2000 });
      await toggle();
      await poll_until("the drawer to hide after the close ends", async () => { const state = await drawer_state(); return !state.open && state.visibility === "hidden" && state.moving === 0; }, { timeout_ms: 4000 });
      const closed_again = await drawer_state();
      expect(!closed_again.reaches_focus && closed_again.left < 0, `the closed ${look} drawer still takes focus or sits on screen: ${JSON.stringify(closed_again)}`);
      // Two clicks in one task end closed, and three end open, with the transition reversed in between.
      await in_frame(`const button = frame.document.querySelector(".desertfox-help-menu-toggle"); button.click(); button.click();`);
      await sleep(500);
      const doubled = await drawer_state();
      expect(!doubled.open && doubled.visibility === "hidden" && !doubled.reaches_focus && !doubled.glow, `the ${look} drawer after a double toggle was ${JSON.stringify(doubled)}`);
      await in_frame(`const button = frame.document.querySelector(".desertfox-help-menu-toggle"); button.click(); button.click(); button.click();`);
      await settled("open", true);
      const tripled = await drawer_state();
      expect(tripled.open && tripled.visibility === "visible" && tripled.left === 0, `the ${look} drawer after a triple toggle was ${JSON.stringify(tripled)}`);
    }
    expect(durations.classic.startsWith("0.15s") && durations.reticle.startsWith("0.26s"), `the open slide lasted ${JSON.stringify(durations)}`);
  });

  await run_case("help drawer: reduced motion removes the slide and the glow and ends in the same state", async () => {
    await open_help_tab();
    await reticle.reduce_motion(true);
    await reticle.use_case("reticle", "dark");
    await open_narrow_frame("reticle");
    expect(await in_frame(`return frame.matchMedia("(prefers-reduced-motion: reduce)").matches;`), "the frame did not read reduced motion");
    await toggle();
    const opened = await drawer_state();
    expect(opened.open && opened.visibility === "visible" && opened.left === 0 && opened.moving === 0, `the drawer under reduced motion was ${JSON.stringify(opened)}`);
    expect(await open_transition() === "0s", `the open transition under reduced motion was ${await open_transition()}`);
    await toggle();
    const closed = await drawer_state();
    expect(!closed.open && closed.visibility === "hidden" && closed.left < 0 && !closed.reaches_focus, `the closed drawer under reduced motion was ${JSON.stringify(closed)}`);
    await reticle.reduce_motion(false);
  });

  // One case per look and scheme, so each stays under the case time cap.
  for (const [look, scheme] of LOOK_CASES) {
    await run_case(`help pages and drawer: shots in the ${look} look, ${scheme} scheme`, async () => {
      if (!process.env.DESERTFOX_SHOT_DIR) return;
      const shot_dir = process.env.DESERTFOX_SHOT_DIR;
      const tag = `${look}-${scheme}`;
      const plain = async (name) => { await sleep(1300); await take_shot(`${shot_dir}/${name}-${tag}.png`); };
      await open_help_tab();
      await reticle.use_case(look, scheme);
      await plain("home");
      await in_help(`view.location.hash = "#/commands";`);
      await poll_until("the Commands page", () => in_help(`return !!view.document.querySelector(".desertfox-help-command");`), { timeout_ms: 8000 });
      await plain("commands");
      await in_help(`view.location.hash = "#/settings";`);
      await poll_until("the Settings page", () => in_help(`return !!view.document.querySelector(".desertfox-settings-row");`), { timeout_ms: 8000 });
      await plain("settings");
      await in_help(`view.location.hash = "";`);
      await open_narrow_frame(look);
      await plain("drawer-closed");
      await toggle();
      await hold_mid_animation();
      await sleep(150);
      await take_shot(`${shot_dir}/drawer-mid-${tag}.png`);
      await release_animations();
      await settled("open", true);
      await sleep(700);
      await take_shot(`${shot_dir}/drawer-open-${tag}.png`);
    });
  }

  await run_case("help pages and drawer: the reduced-motion shots", async () => {
    if (!process.env.DESERTFOX_SHOT_DIR) return;
    const shot_dir = process.env.DESERTFOX_SHOT_DIR;
    // Reticle dark with no animation. The drawer lands at once, so there is no mid-open shot.
    await open_help_tab();
    await reticle.reduce_motion(true);
    await reticle.use_case("reticle", "dark");
    await sleep(1300);
    await take_shot(`${shot_dir}/home-reticle-dark-reduced.png`);
    await open_narrow_frame("reticle");
    await toggle();
    await sleep(150);
    await take_shot(`${shot_dir}/drawer-open-reticle-dark-reduced.png`);
    await reticle.reduce_motion(false);
  });
}
