// The shipped Maps rows: hjkl send arrow keys to the map while nothing else has focus, and fall through to DesertFox's own keys when another element has focus. The shipped rows match google.com only, so this piece lays the shipped binds on a test address with the site pattern swapped.
// The stand-in map records each keydown it receives while it has focus, as Maps pans only on keys sent to its map element while that element has focus. Beside it sits a focusable panel that scrolls, as the Maps place panel does.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";

export const areas = ["keys", "config", "scroll", "bundles"];

const toml = (value) => (typeof value !== "object" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(toml).join(", ")}]` : `{ ${Object.entries(value).map(([key, entry]) => `${JSON.stringify(key)} = ${toml(entry)}`).join(", ")} }`);

export async function run_cases({ config_copy, load_config_dir, setup, run_case, open_page, press_keys, in_active_tab, poll_until, expect, sleep }) {
  await setup("load the shipped Maps binds as a row for the maps_ pages", async () => {
    const shipped = DEFAULT_SITE_ROWS.find(({ name }) => name === "maps")?.row;
    if (!shipped) throw new Error("no shipped site row named maps");
    const dir = config_copy();
    const { site: _site, bind, ...columns } = shipped;
    const column_lines = Object.entries(columns).map(([name, value]) => `${name} = ${toml(value)}`);
    appendFileSync(join(dir, "settings.toml"), ["", "[[site_rules]]", 'site = "*://127.0.0.1/*?id=maps_*"', `bind = ${toml(bind)}`, ...column_lines, ""].join("\n"));
    await load_config_dir(dir);
  });

  // The controls page brings a field (#first) and enough filler to scroll the page. The field page focuses its field as it loads, as Maps focuses its search box.
  const open_map = async (id, kind = "controls") => {
    await open_page(kind, `maps_${id}`, { new_tab: true });
    await in_active_tab(`(() => {
      const map = document.createElement("div");
      map.setAttribute("role", "application");
      map.tabIndex = 0;
      map.style.cssText = "width:300px;height:100px";
      document.documentElement.dataset.pan = "";
      map.addEventListener("keydown", (event) => { if (document.activeElement === map) document.documentElement.dataset.pan += event.key + ","; });
      const panel = document.createElement("div");
      panel.id = "panel";
      panel.tabIndex = 0;
      panel.style.cssText = "width:300px;height:150px;overflow:auto";
      panel.innerHTML = '<div style="height:3000px">places</div>';
      document.body.prepend(map, panel);
      return true;
    })()`);
  };
  const pans = () => in_active_tab("document.documentElement.dataset.pan");
  const expect_pans = async (wanted) => {
    await poll_until(`map keys ${wanted}`, async () => (await pans()) === wanted);
    // A bound key must not also scroll, so the page stays at the top.
    await sleep(200);
    expect((await pans()) === wanted, `the map keys changed to ${await pans()}`);
    expect((await in_active_tab("scrollY")) === 0, "a bound key also scrolled the page");
  };
  const focus = (selector) => in_active_tab(`(document.querySelector(${JSON.stringify(selector)}).focus(), document.activeElement === document.querySelector(${JSON.stringify(selector)}))`);

  await run_case("with body focused, h, j, k and l send one arrow each to the map", async () => {
    await open_map("body");
    expect((await in_active_tab("document.activeElement === document.body")) === true, "something other than body has focus");
    await press_keys("j");
    await expect_pans("ArrowDown,");
    await press_keys("hkl");
    await expect_pans("ArrowDown,ArrowLeft,ArrowUp,ArrowRight,");
  });

  await run_case("on a page that focuses its search field as it loads, j pans the map", async () => {
    await open_map("load", "field");
    await poll_until("the field lost the load-time focus", async () => (await in_active_tab('document.activeElement?.id ?? ""')) !== "field");
    await press_keys("j");
    await expect_pans("ArrowDown,");
    expect((await in_active_tab('document.getElementById("field").value')) === "", "j typed into the field");
  });

  await run_case("after Escape blurs the focused map, j focuses it again and pans", async () => {
    await open_map("escape");
    expect(await focus('div[role="application"]'), "the map took no focus");
    await press_keys("-k", "Escape");
    await poll_until("Escape blurred the map", async () => (await in_active_tab("document.activeElement === document.body")) === true);
    await press_keys("j");
    await expect_pans("ArrowDown,");
  });

  await run_case("in insert mode in a field, j types and sends nothing to the map", async () => {
    await open_map("field");
    expect(await focus("#first"), "the field took no focus");
    await press_keys("j");
    await poll_until("the field holds j", async () => (await in_active_tab('document.getElementById("first").value')) === "j");
    await sleep(200);
    expect((await pans()) === "", `a key reached the map: ${await pans()}`);
  });
}
