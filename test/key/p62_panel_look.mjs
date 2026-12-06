// The look of the in-page panels in each ui style: which-key (with each corner shape), toast, mode badge, hint labels and the item box.
// The shadow roots are closed, so the cases that need pixels save shots under DESERTFOX_SHOT_DIR for a person to read. Names start with `panel-`.
import { evaluate_in_chrome } from "./rdp.mjs";

export const areas = ["whichkey", "hints", "ui"];

const SCHEME_PREF = "layout.css.prefers-color-scheme.content-override";
const MOTION_PREF = "ui.prefersReducedMotion";

export async function run_cases(context) {
  const { rdp, take_shot, run_case, send_keys, press_keys, poll_until, open_page, wait_event, events, expect, sleep, run_line, wait_cmdline, hint_label_count, in_active_tab, on_teardown } = context;
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;
  const pref = (name, value) => evaluate_in_chrome(rdp, `Services.prefs.setIntPref(${JSON.stringify(name)}, ${value})`);
  // Both prefs are cleared when the run ends, whether or not a case below fails.
  const clear_pref = (name) => evaluate_in_chrome(rdp, `Services.prefs.clearUserPref(${JSON.stringify(name)})`);
  on_teardown(() => clear_pref(SCHEME_PREF));
  on_teardown(() => clear_pref(MOTION_PREF));
  // One computed style of a node in the which-key panel's closed shadow root, or null when the panel or the node is missing.
  const panel_style = (selector, property) => in_active_tab(`(() => { const host = [...document.documentElement.children].find((child) => child.hasAttribute("data-desertfox-whichkey")); const node = host?.openOrClosedShadowRoot?.querySelector(${JSON.stringify(selector)}); return node ? getComputedStyle(node)[${JSON.stringify(property)}] : null; })()`);
  let current_style = "reticle";
  const set_scheme = (scheme) => pref(SCHEME_PREF, scheme === "dark" ? 0 : 1);
  // Catppuccin has a dark set (Mocha) and a light one (Latte).
  const set = async (line) => { await run_line(line); await wait_cmdline((state) => !state.open, "the command line to close"); await sleep(400); };
  const shot = async (name) => { if (shot_dir) { await sleep(400); await take_shot(`${shot_dir}/panel-${current_style}-${name}.png`); } };
  const escape = async () => { await send_keys("-k", "Escape"); await sleep(150); };
  const open_panel = async (page_id) => {
    const mark = events.length;
    await press_keys("g");
    await wait_event(mark, (event) => event.type === "whichkey" && event.page_id === page_id && event.value !== "", "the which-key panel");
  };
  await open_page("page", "pl", { new_tab: true });
  await set(":set -t theme catppuccin");

  for (const style of ["reticle", "neovim", "terminal", "modern"]) {
  current_style = style;
  await set(`:set -t ui_style ${style}`);
  for (const scheme of ["dark", "light"]) {
    await set_scheme(scheme);
    // The light scheme keeps only the grab badge, whose text color is what the light set can break. The other cases read the same style rules in both schemes.
    if (scheme === "dark") {
      for (const border of ["square", "round", "chamfer"]) {
        await run_case(`${style}: which-key panel and badge in ${scheme} with ${border} corners`, async () => {
          await set(`:set -t which_key_border ${border}`);
          await open_page("page", "pl", { new_tab: true });
          await open_panel("pl");
          const radius = await panel_style(".frame", "borderTopLeftRadius");
          const clip = await panel_style(".frame", "clipPath");
          expect(radius === (style === "modern" && border === "round" ? "14px" : border === "round" ? "6px" : "0px"), `the ${border} frame had radius ${radius}`);
          expect((clip !== "none") === (border === "chamfer"), `the ${border} frame had clip-path ${clip}`);
          await shot(`whichkey-${scheme}-${border}`);
          await escape();
        });
      }
      await run_case(`${style}: which-key panel in ${scheme} with the corners left to the style`, async () => {
        await set(":set -t which_key_border style");
        await open_page("page", "pl", { new_tab: true });
        await open_panel("pl");
        const radius = await panel_style(".frame", "borderTopLeftRadius");
        const clip = await panel_style(".frame", "clipPath");
        expect(radius === (style === "modern" ? "14px" : "0px") && clip === "none", `the style's own frame had radius ${radius} and clip-path ${clip}`);
        await shot(`whichkey-${scheme}-default`);
        await escape();
      });
    }
    await run_case(`${style}: the grab badge keeps readable text in ${scheme}`, async () => {
      await open_page("drag", "range_enter", { new_tab: true });
      const mark = events.length;
      await press_keys(";Gg");
      await poll_until("the hint labels", async () => (await hint_label_count()) > 0);
      const first_label = await in_active_tab(`(() => { const host = [...document.documentElement.children].find((child) => child.getAttribute("data-desertfox-layer") === "${2147483647 - 4}"); return host.openOrClosedShadowRoot.querySelector(".desertfox-hint").textContent; })()`);
      await press_keys(first_label.toLowerCase());
      await wait_event(mark, (event) => event.type === "indicator" && event.label === "GRAB", "the GRAB badge");
      const look = await in_active_tab(`(() => { const host = [...document.documentElement.children].find((child) => child.hasAttribute("data-desertfox-mode")); const style = getComputedStyle(host.openOrClosedShadowRoot.querySelector(".desertfox-mode")); return { color: style.color, background: style.backgroundColor }; })()`);
      expect(look.color !== look.background, `the grab badge text is the badge color: ${JSON.stringify(look)}`);
      await shot(`grab-badge-${scheme}`);
      await escape();
    });
    if (scheme === "dark") {
      await run_case(`${style}: toast, hint labels and item box in ${scheme}`, async () => {
        await open_page("caret", "pl_toast", { new_tab: true });
        await send_keys("gV");
        await send_keys("v");
        await send_keys("e");
        const mark = events.length;
        await send_keys("y");
        await wait_event(mark, (event) => event.type === "toast" && event.page_id === "pl_toast", "the copied toast");
        await shot(`toast-${scheme}`);
        await escape();
        await escape();
        await open_page("hints", "pl_hints", { new_tab: true });
        await press_keys("f");
        await poll_until("the hint labels", async () => (await hint_label_count()) > 0);
        await shot(`hints-${scheme}`);
        await escape();
        await open_page("item_list", "pl_item", { new_tab: true });
        await press_keys("I");
        await press_keys("j");
        await sleep(600);
        await shot(`item-${scheme}`);
        await escape();
      });
    }
  }

  await run_case(`${style}: which-key panel under reduced motion`, async () => {
    await set_scheme("dark");
    await pref(MOTION_PREF, 1);
    await open_page("page", "pl_rm", { new_tab: true });
    await open_panel("pl_rm");
    const reduced = await panel_style(".desertfox-whichkey", "animationName");
    expect(reduced === "none", `the panel fade ran under reduced motion: ${reduced}`);
    await shot("whichkey-reduced-motion");
    await escape();
    await clear_pref(MOTION_PREF);
    await open_page("page", "pl_motion", { new_tab: true });
    await open_panel("pl_motion");
    const normal = await panel_style(".desertfox-whichkey", "animationName");
    expect(normal === (style === "reticle" ? "desertfox-fade-in" : style === "modern" ? "desertfox-modern-rise" : "none"), `the ${style} panel animation was ${normal} with motion allowed`);
    await escape();
  });
  }
}
