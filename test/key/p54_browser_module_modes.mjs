// The browser module's modes on a page with no DesertFox page code (browser_module/sources/commands.js): `i` starts insert mode, the page gets the keys, Escape leaves it, and the status bar shows the mode. Escape in a field blurs it and <A-Escape> sends the page an Escape.
// The module reads the mode from the attribute `desertfox-module-mode` of the tab's <browser>, which the bar draws and this piece reads.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const MODE_ATTRIBUTE = "desertfox-module-mode";
const ALT_ESCAPE = ["-M", "alt", "-k", "Escape", "-m", "alt"];

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, on_teardown, run_line, sleep, config_copy, config_dir, load_config_dir } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, focus_page, in_selected_page, close_selected_tab, home, switches_none, switches_one } = steps;

  const module_mode = () => chrome(`(async () => ${W}.gBrowser.selectedBrowser.getAttribute(${JSON.stringify(MODE_ATTRIBUTE)}))()`);
  const bar_mode = () =>
    chrome(`(async () => {
      const bar = ${W}.document.getElementById("desertfox-statusbar");
      return bar?.hasAttribute("data-on") ? bar.querySelector(".dfx-left")?.firstElementChild?.textContent ?? null : null;
    })()`);
  const field_focused = () => chrome(`(async () => ${W}.windowUtils.IMEStatus === Components.interfaces.nsIDOMWindowUtils.IME_STATUS_ENABLED)()`);
  // The keys the page's own listener sees, as "key:trusted", so a key the module took shows nothing.
  const watch_page_keys = () => in_selected_page(`(win) => { win.document.documentElement.dataset.seen = ""; win.addEventListener("keydown", (event) => { win.document.documentElement.dataset.seen += event.key + ":" + event.isTrusted + ":" + event.altKey + " "; }, true); return true; }`);
  const seen_keys = () => in_selected_page(`(win) => win.document.documentElement.dataset.seen`);
  const focus_search_box = async (selector) => {
    await in_selected_page(`(win) => { win.document.querySelector(${JSON.stringify(selector)})?.focus(); return true; }`);
    await poll_until("the search box to take the focus", field_focused);
  };
  const page_ready = async (page) => {
    await poll_until(`${page} to draw its content`, () => in_selected_page(`(win) => win.document.readyState === "complete" && (win.document.body?.textContent?.length ?? 0) > 20`), { timeout_ms: 8000 });
    await focus_page();
  };

  await setup("turn the module on, with the mode keys in its tree", async () => {
    await steps.turn_on_module();
    await poll_until("the tree to hold the mode keys and the state to hold the insert table", async () => {
      const state = await session_value(STATE_KEY);
      return state?.tree?.children?.i?.native === "mode.insert" && state.insert_keys?.some((row) => row.key === "<Escape>" && row.id === "mode.escape");
    }, { timeout_ms: 8000 });
    const hello = await session_value("desertfox_browser_module_hello");
    expect(hello?.v !== undefined && !(hello.off ?? []).includes("commands"), `the hello says ${JSON.stringify(hello)}`);
  });
  on_teardown(() => run_line(":unset browser_bar"));
  await run_line(":set browser_bar true");

  for (const page of ["about:preferences"]) {
    await run_case(`on ${page}: i gives j to the page, the badge shows INSERT, and Escape leaves it`, async () => {
      await home(`bmm_${page.replace(/\W+/g, "_")}`);
      await open_tab(page);
      await page_ready(page);
      await watch_page_keys();
      await press_keys("j");
      await sleep(300);
      expect(!(await seen_keys()).includes("j:"), "the module took j before insert mode");

      await press_keys("i");
      await poll_until("the attribute to say insert", async () => (await module_mode()) === "insert");
      await poll_until("INSERT in the bar", async () => (await bar_mode()) === "INSERT", { timeout_ms: 5000 });
      await press_keys("j");
      await poll_until("j to reach the page in insert mode", async () => (await seen_keys()).includes("j:true"));
      await switches_none("J in insert mode");

      await press_keys("-k", "Escape");
      await poll_until("the attribute to go", async () => (await module_mode()) === null);
      await poll_until("NORMAL in the bar", async () => (await bar_mode()) === "NORMAL", { timeout_ms: 5000 });
      expect(!(await seen_keys()).includes("Escape:"), `the page saw the Escape that left insert mode: ${await seen_keys()}`);
      await switches_one("J after insert mode ends");
      await close_selected_tab();
    });
  }

  await run_case("on about:preferences: Escape in the search box blurs it and leaves the page's Escape unrun, and <A-Escape> sends the page an Escape and keeps the focus", async () => {
    await home("bmm_field");
    await open_tab("about:preferences");
    await page_ready("about:preferences");
    await watch_page_keys();
    await focus_search_box("#searchInput");
    await press_keys("-k", "Escape");
    await poll_until("Escape to take the focus out of the search box", async () => !(await field_focused()));
    expect(!(await seen_keys()).includes("Escape:true"), `the page saw the user's Escape: ${await seen_keys()}`);

    await focus_search_box("#searchInput");
    await in_selected_page(`(win) => { win.document.documentElement.dataset.seen = ""; return true; }`);
    await press_keys(...ALT_ESCAPE);
    // This page has the system principal, so the module's sent Escape is trusted: the page gets exactly that one Escape, and the user's own <A-Escape> never reaches it.
    const escapes_seen = async () => ((await seen_keys()).match(/Escape:/g) ?? []).length;
    await poll_until("the page to get the sent Escape", async () => (await escapes_seen()) >= 1);
    await sleep(300);
    // The entry is key:trusted:alt. The sent Escape has no Alt, so an Alt one is the user's own key leaking through.
    expect((await escapes_seen()) === 1 && (await seen_keys()).includes("Escape:true:false"), `the page did not see exactly the one Escape the module sent: ${await seen_keys()}`);
    expect(await field_focused(), "<A-Escape> blurred the field");
    await close_selected_tab();
    // The piece's teardown opens the line, which needs a DesertFox page in front.
    await home("bmm_end");
  });

  // `[insert] jk = mode.escape` in a field on a locked page: the module holds j back, and types it when the sequence breaks or `timeoutlen` (1000 ms) passes.
  await setup("bind [insert] jk to mode.escape and wait for the module to hold the row", async () => {
    const dir = config_copy();
    writeFileSync(join(dir, "keymap.d", "90-insert-seq.toml"), '[insert]\njk = "mode.escape"\n');
    on_teardown(() => load_config_dir(config_dir));
    await load_config_dir(dir);
    await poll_until("the state to hold the jk row and its wait", async () => {
      const state = await session_value(STATE_KEY);
      return state?.insert_keys?.some((row) => row.keys?.join("") === "jk") && state.insert_timeout_ms === 1000;
    }, { timeout_ms: 8000 });
  });

  // A field of each kind in the page of about:preferences, which has the system principal and no content script.
  const add_field = async (kind) => {
    await in_selected_page(`(win) => {
      const doc = win.document;
      doc.getElementById("dfseq")?.remove();
      const box = doc.createElementNS("http://www.w3.org/1999/xhtml", "input");
      box.id = "dfseq";
      box.type = ${JSON.stringify(kind)};
      box.dataset.typed = "";
      box.addEventListener("beforeinput", (event) => { box.dataset.typed += event.data ?? ""; });
      box.style.cssText = "position: fixed; top: 0; left: 0; z-index: 99999";
      doc.documentElement.appendChild(box);
      box.focus();
      return true;
    }`);
    await poll_until(`the ${kind} field to take the focus`, field_focused);
  };
  // `typed` is what the field's beforeinput events carried, in order. A number field reads "" as its value while a letter is in it, so its order comes from here.
  const field_state = async () => in_selected_page(`(win) => { const box = win.document.getElementById("dfseq"); return { value: box.value, bad: box.validity.badInput, focused: win.document.activeElement === box, typed: box.dataset.typed ?? "" }; }`);
  // Number fields keep letters as bad input, so their value reads "" and the flag says a letter is in them.
  const typed_in = async (kind, text) => {
    const { value, bad, typed } = await field_state();
    return kind === "number" ? (text === "" ? !bad && value === "" : bad && typed === text) : value === text;
  };
  const HELD_CHECK_MS = 200;
  const PAST_TIMEOUT_MS = 1500;
  for (const kind of ["search", "text", "email", "number"]) {
    await run_case(`on a locked page, a ${kind} field: jk leaves and leaves no j, ja types ja, and a pause types j`, async () => {
      await home(`bmm_seq_${kind}`);
      await open_tab("about:preferences");
      await page_ready("about:preferences");
      await add_field(kind);
      await press_keys("j");
      await sleep(HELD_CHECK_MS);
      expect(await typed_in(kind, ""), `j reached the ${kind} field while the sequence waited`);
      await press_keys("k");
      await poll_until("the field to lose the focus", async () => !(await field_state()).focused);
      expect(await typed_in(kind, ""), `the ${kind} field holds a j after jk`);

      await add_field(kind);
      await press_keys("j", "a");
      await sleep(HELD_CHECK_MS);
      expect(await typed_in(kind, "ja"), `the ${kind} field reads ${JSON.stringify(await field_state())} and not ja`);
      expect((await field_state()).focused, "ja took the focus out of the field");

      await add_field(kind);
      await press_keys("j");
      await sleep(PAST_TIMEOUT_MS);
      await poll_until(`the ${kind} field to read j after the pause`, async () => typed_in(kind, "j"));
      expect((await field_state()).focused, "the pause took the focus out of the field");
      await close_selected_tab();
      await home("bmm_seq_end");
    });
  }
}
