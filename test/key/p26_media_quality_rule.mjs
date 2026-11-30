// The media_quality rule: a fake site player (the /quality fixture) starts at 720p, and the rule takes it to its level on a fresh load and after an in-site navigation. The config sets the global max, because the shipped default auto leaves players alone. Site rows override it, off leaves the page alone, and a manual `media quality` choice stands.
// The rows live in a config copy, so no other piece sees them. The fixture reports each range call the extension makes as a quality_set event.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const areas = ["media", "config"];

const ROWS = `
[[site_rules]]
site = "*://127.0.0.1/quality?id=p26_yt_min*"
media_quality = "min"

[[site_rules]]
site = "*://127.0.0.1/quality?id=p26_yt_height*"
media_quality = 480

[[site_rules]]
site = "*://127.0.0.1/quality?id=p26_frame_yt_inner*"
media_quality = "min"

[[site_rules]]
site = "*://127.0.0.1/quality?id=p26_yt_off*"
media_quality = "off"
`;

export async function run_cases({ config_copy, load_config_dir, setup, run_case, open_page, in_active_tab, wait_event, expect_absent, events, sleep, expect }) {
  await setup("load a config with media_quality rows for the p26_ pages", async () => {
    const dir = config_copy();
    // The global key goes first: after a table header it would belong to that table.
    const settings_path = join(dir, "settings.toml");
    writeFileSync(settings_path, `media_quality = "max"\n${readFileSync(settings_path, "utf8")}`);
    appendFileSync(settings_path, ROWS);
    await load_config_dir(dir);
  });

  const on_set = (page_id, check = () => true) => (event) => event.page_id === page_id && event.type === "quality_set" && check(event);
  const navigate = () => in_active_tab('document.getElementById("navigate").click(); 0');

  await run_case("the global max takes a fresh load to the top level, and an in-site navigation to the top again", async () => {
    let mark = events.length;
    await open_page("quality", "p26_yt", { new_tab: true });
    await wait_event(mark, on_set("p26_yt", (event) => event.low === "hd1080" && event.high === "hd1080"), "the fresh load at 1080p");
    // The player reaches its level and the rule goes quiet. The navigation starts the next video at 720p 800 ms later.
    await sleep(500);
    mark = events.length;
    await navigate();
    await wait_event(mark, on_set("p26_yt", (event) => event.low === "hd1080"), "the navigation to 1080p");
    const level = await in_active_tab("document.documentElement.dataset.level");
    expect(level === "hd1080", `the new video plays at ${level}`);
  });

  await run_case("a player in a frame gets the rule of the frame's own address, not the top page's", async () => {
    const mark = events.length;
    await open_page("quality_frame", "p26_frame", { new_tab: true });
    await wait_event(mark, on_set("p26_frame_yt_inner", (event) => event.low === "large"), "the framed player at the min row's 480p");
    expect(!events.slice(mark).some(on_set("p26_frame_yt_inner", (event) => event.low === "hd1080")), "the framed player got the global max");
  });

  await run_case("a video inside an open shadow root, found by the look-again check, gets the rule", async () => {
    const mark = events.length;
    await open_page("quality", "p26_lazyshadow", { new_tab: true });
    await wait_event(mark, on_set("p26_lazyshadow", (event) => event.low === "hd1080"), "the player beside the shadow-root video at 1080p", 17000);
  });

  await run_case("a player in an about:blank frame gets the rule", async () => {
    const mark = events.length;
    await open_page("quality", "p26_blank", { new_tab: true });
    await wait_event(mark, on_set("p26_blank", (event) => event.low === "hd1080"), "the player of the about:blank frame at 1080p", 8000);
  });
}
