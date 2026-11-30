// A guarded bind on a key with no default leaf hands the key to the page once its guard fails.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

export const areas = ["keys", "config", "bundles"];

export async function run_cases({ config_copy, load_config_dir, setup, run_case, open_page, press_keys, in_active_tab, poll_until, expect, sleep }) {
  await setup("load a row with a guarded Q for the pass_ pages", async () => {
    const dir = config_copy();
    const list = "table.list tr.row";
    appendFileSync(join(dir, "settings.toml"), ["", "[[site_rules]]", 'site = "*://127.0.0.1/*?id=pass_*"', `bind = { Q = { run = "page.item --direction=first ${list}", when_present = "${list}" } }`, ""].join("\n"));
    await load_config_dir(dir);
  });

  const focused = () => in_active_tab("document.activeElement?.id ?? ''");

  // Q is bound nowhere by default, so a failed guard leaves nothing to fall back to.
  const open_pass = async (id) => {
    await open_page("controls", `pass_${id}`, { new_tab: true });
    await in_active_tab(`(() => {
      window.seen_keys = [];
      document.addEventListener("keydown", (event) => event.key !== "Shift" && window.seen_keys.push(event.key));
      document.activeElement?.blur();
      return true;
    })()`);
  };
  const seen_keys = () => in_active_tab("window.seen_keys.join('')");

  await run_case("a guarded key with no default leaf reaches the page once its guard fails", async () => {
    await open_pass("fails");
    await press_keys("Q");
    await poll_until("the page to see Q", async () => (await seen_keys()) === "Q");
    await sleep(100);
    expect((await focused()) === "", `Q focused ${await focused()}`);
  });
}
