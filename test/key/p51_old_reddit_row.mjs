// The shipped old_reddit row on a stand-in old.reddit.com thread (the `old_reddit` page of the test server): Space and za click the comment's own a.expand and no vote arrow, the head of a parent comment is the one pressed and not its reply's, and the row has no tree keys.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";

export const areas = ["keys", "config", "bundles"];

const toml = (value) => (typeof value !== "object" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(toml).join(", ")}]` : `{ ${Object.entries(value).map(([key, entry]) => `${JSON.stringify(key)} = ${toml(entry)}`).join(", ")} }`);

export async function run_cases({ config_copy, load_config_dir, setup, run_case, run_line, open_page, press_keys, in_active_tab, poll_until, expect }) {
  await setup("load the shipped old_reddit row for the stand-in thread", async () => {
    const dir = config_copy();
    const { site: _site, ...columns } = DEFAULT_SITE_ROWS.find((entry) => entry.name === "old_reddit").row;
    appendFileSync(join(dir, "settings.toml"), ["", "[[site_rules]]", 'site = "*://127.0.0.1/old_reddit*"', ...Object.entries(columns).map(([column, value]) => `${column} = ${toml(value)}`), ""].join("\n"));
    await load_config_dir(dir);
  });

  const focused = () => in_active_tab("document.activeElement?.id ?? ''");
  const expect_focus = (wanted) => poll_until(`focus on ${wanted}`, async () => (await focused()) === wanted);
  const clicks = () => in_active_tab("document.documentElement.dataset.clicks ?? ''");
  const open_thread = async (id) => {
    await open_page("old_reddit", `old_${id}`, { new_tab: true });
    await run_line("mode item");
    await poll_until("item mode", async () => (await in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode")`)) === "ITEM");
    await press_keys("j");
    await expect_focus("link0");
  };

  await run_case("Space folds the parent comment by its own head and unfolds it again, and presses no vote arrow", async () => {
    await open_thread("space");
    await press_keys("-k", "space");
    await poll_until("the fold click on the parent's head", async () => (await clicks()) === "exp0,");
    await press_keys("-k", "space");
    await poll_until("the unfold click", async () => (await clicks()) === "exp0,exp0,");
  });

  await run_case("j goes from a parent comment to its first reply, then to the next comment", async () => {
    await open_thread("walk");
    await press_keys("j");
    await expect_focus("link1");
    await press_keys("j");
    await expect_focus("link2");
    await press_keys("k");
    await expect_focus("link1");
  });

  await run_case("j onto a comment that starts collapsed, which has no shown link, and Space unfolds that comment", async () => {
    await open_thread("collapsed");
    await press_keys("jj");
    await expect_focus("link2");
    await press_keys("j");
    await expect_focus("e3");
    await press_keys("-k", "space");
    await poll_until("the unfold click on the collapsed comment", async () => (await clicks()) === "exp3,");
    await press_keys("j");
    await expect_focus("link4");
  });

  await run_case("za folds the comment, and j skips the replies it hid", async () => {
    await open_thread("za");
    await press_keys("za");
    await poll_until("the fold click", async () => (await clicks()) === "exp0,");
    await press_keys("j");
    await expect_focus("link2");
  });

  await run_case("h and l are not tree keys here: on the item they keep their sideways scroll", async () => {
    await open_thread("tree");
    await in_active_tab(`(() => { const wide = document.createElement("div"); wide.style.cssText = "width:3000px;height:1px"; document.body.prepend(wide); return true; })()`);
    await press_keys("l");
    await poll_until("the scroll right", async () => (await in_active_tab("window.scrollX")) > 0);
    expect((await clicks()) === "", "no comment was folded by l");
  });
}
