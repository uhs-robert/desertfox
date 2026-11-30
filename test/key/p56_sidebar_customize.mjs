// The browser module's sidebar keys on the Customize page, with real keys: opening it from the sidebar puts the focus on its first control, j, k, gg and G move between the controls, Enter toggles a checkbox, Space stays Firefox's and Escape goes back to the page. The later keys of the hint keys ;c and ;yl start no walk there.
// A toggle changes a sidebar pref, so the piece records every user value under `sidebar.` first and puts them back in the teardown.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { module_steps, NO_EFFECT_MS } from "./browser_module_steps.mjs";

export const areas = ["keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, open_page, on_teardown, config_copy, load_config_dir, config_dir } = context;
  const steps = module_steps(context);
  const { chrome, session_value, module_status } = steps;

  const sidebar_prefs = () =>
    chrome(`(async () => {
      const found = {};
      for (const name of Services.prefs.getChildList("sidebar.")) {
        if (!Services.prefs.prefHasUserValue(name)) continue;
        const type = Services.prefs.getPrefType(name);
        found[name] = type === Services.prefs.PREF_BOOL ? Services.prefs.getBoolPref(name) : type === Services.prefs.PREF_INT ? Services.prefs.getIntPref(name) : Services.prefs.getStringPref(name);
      }
      return found;
    })()`);
  const restore_prefs = (before) =>
    chrome(`(async () => {
      const before = ${JSON.stringify(before)};
      for (const name of Services.prefs.getChildList("sidebar.")) if (!(name in before)) Services.prefs.clearUserPref(name);
      for (const [name, value] of Object.entries(before)) {
        if (typeof value === "boolean") Services.prefs.setBoolPref(name, value);
        else if (typeof value === "number") Services.prefs.setIntPref(name, value);
        else Services.prefs.setStringPref(name, value);
      }
    })()`);

  // The focused control of the Customize page as an index into its checkboxes and links, in Tab order.
  const where = () =>
    chrome(`(async () => {
      const w = ${W};
      const doc = w.SidebarController.browser.contentDocument;
      const controls = [];
      const walk = (root) => { for (const el of root.querySelectorAll("*")) { if (["input", "a", "button"].includes(el.localName) && el.checkVisibility() && !el.disabled && el.getAttribute("tabindex") !== "-1") controls.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
      walk(doc);
      let active = doc.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      return { url: doc.documentURI, count: controls.length, index: controls.indexOf(active), checked: controls.map((el) => (el.localName === "input" ? el.checked : null)), page: w.document.activeElement === w.gBrowser.selectedBrowser, in_panel: w.document.activeElement === w.SidebarController.browser };
    })()`);
  const explain = async (wait) => {
    try {
      return await wait;
    } catch (error) {
      throw new Error(`${error.message}: ${JSON.stringify({ where: await where(), status: await module_status() })}`);
    }
  };
  const open_customize = async () => {
    await chrome(`(async () => { const w = ${W}; w.focus(); await w.SidebarController.show("viewCustomizeSidebar"); })()`);
    await explain(poll_until("the Customize page to take the focus on its first control", async () => {
      const now = await where();
      return now.count > 2 && now.index === 0 && now.in_panel;
    }, { timeout_ms: 8000 }));
  };
  const hide_panel = () => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); w.gBrowser.selectedBrowser.focus(); })()`);
  const index_after = async (keys, wanted) => {
    await press_keys(...keys);
    await explain(poll_until(`${keys.join(" ")} to move the focus to control ${wanted}`, async () => (await where()).index === wanted));
  };

  await setup("record the sidebar prefs, turn the module on and open a page", async () => {
    const before = await sidebar_prefs();
    on_teardown(hide_panel);
    on_teardown(() => restore_prefs(before));
    await steps.turn_on_module();
    expect((await module_status()).features.includes("desertfox-sidebar.js"), `the sidebar feature is not loaded: ${JSON.stringify(await module_status())}`);
    await open_page("page", "p56_a", { new_tab: false });
    await poll_until("the state to carry the sidebar table", async () => ((await session_value(STATE_KEY))?.sidebar_keys?.length ?? 0) === 16, { timeout_ms: 5000 });
  });

  await run_case("opening Customize focuses its first control, and j, k, G and gg move between the controls", async () => {
    await open_customize();
    const { count } = await where();
    await index_after(["j"], 1);
    await index_after(["j"], 2);
    await index_after(["k"], 1);
    await index_after(["G"], count - 1);
    await index_after(["j"], count - 1);
    await index_after(["g", "g"], 0);
  });

  // The "show on the right" checkbox: its toggle only moves the sidebar to the other side, so the case cannot hide the panel whatever layout the profile has. Its input is read or focused through the checkbox's shadow root.
  const position_input = (act) =>
    chrome(`(async () => {
      const doc = ${W}.SidebarController.browser.contentDocument;
      const find = (root) => { for (const el of root.querySelectorAll("*")) { if (el.id === "position") return el.shadowRoot?.querySelector("input") ?? null; const inner = el.shadowRoot && find(el.shadowRoot); if (inner) return inner; } return null; };
      const input = find(doc);
      ${act}
    })()`);
  const position_checked = () => position_input("return input.checked;");

  await run_case("Enter toggles the focused checkbox, Enter again puts it back, and Space is still Firefox's", async () => {
    await open_customize();
    await position_input("input.focus(); return true;");
    await explain(poll_until("the position checkbox to take the focus", async () => (await where()).index > 0));
    const before = await position_checked();
    await press_keys("-k", "Return");
    await explain(poll_until("Enter to toggle the checkbox", async () => (await position_checked()) === !before));
    await press_keys("-k", "Return");
    await explain(poll_until("Enter to toggle it back", async () => (await position_checked()) === before));
    await press_keys(" ");
    await explain(poll_until("Space to toggle the checkbox", async () => (await position_checked()) === !before));
    await press_keys(" ");
    await explain(poll_until("Space to toggle it back", async () => (await position_checked()) === before));
  });

  await run_case("Tab moves on from the focused control and Escape goes back to the page", async () => {
    await open_customize();
    await press_keys("-k", "Tab");
    await explain(poll_until("Tab to move to the next control", async () => (await where()).index === 1));
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to give the focus back to the page", async () => (await where()).page));
    await sleep(100);
    await hide_panel();
  });

  const held_by = () => chrome(`(async () => Services.desertfox_browser_module.keys_held_by(${W}) ?? null)()`);
  const layer_count = () => chrome(`(async () => ${W}.document.querySelectorAll(".desertfox-chrome-hints").length)()`);
  // `group` is the hint key's second key, which alone starts a walk there: without that the hint key could not leak.
  async function expect_inert_hint_key(hint_key, group) {
    await open_customize();
    try {
      await press_keys(group);
      await explain(poll_until(`${group} alone to start the walk`, async () => (await held_by()) === "sidebar_once"));
      await press_keys("-k", "Escape");
      await explain(poll_until("Escape to end the walk", async () => (await held_by()) === null));
      let typed = "";
      for (const key of hint_key) {
        typed += key;
        await press_keys(key);
        await sleep(NO_EFFECT_MS);
        const holder = await held_by();
        expect(holder === null, `${typed} on Customize left the keys held by ${holder}`);
      }
      const now = await where();
      expect(now.in_panel && now.index === 0, `${typed} moved the focus: ${JSON.stringify(now)}`);
      expect((await layer_count()) === 0, `${typed} drew labels on Customize`);
    } finally {
      await hide_panel();
    }
  }

  await run_case("no key of ;yl starts the y group on Customize", async () => {
    await poll_until("the state to list ;yl as a page hint key", async () => (await session_value(STATE_KEY))?.tree?.hint_keys?.includes("; y l") === true, { timeout_ms: 5000 });
    await expect_inert_hint_key([";", "y", "l"], "y");
  });

  await run_case("no key of ;c starts a c group on Customize", async () => {
    const dir = config_copy();
    const has_c_group = async () => (await session_value(STATE_KEY))?.tree?.children?.c?.children?.q !== undefined;
    writeFileSync(join(dir, "keymap.d", "90-c-group.toml"), '[normal]\ncq = "tab.next"\n');
    await load_config_dir(dir);
    try {
      await poll_until("the state to carry the c group", has_c_group, { timeout_ms: 5000 });
      await expect_inert_hint_key([";", "c"], "c");
    } finally {
      await load_config_dir(config_dir);
      await poll_until("the state to drop the c group", async () => !(await has_c_group()), { timeout_ms: 5000 });
    }
  });
}
