// The full take of the launch video (about 2:20), played by demo.mjs in take mode. One film, every key typed by a script at a human pace.
// The beats follow launch/posts/video-shot-list.md. The shots are the ones of demo_scenes.mjs, played in the order of the video on the signed add-on.
// Each beat records its start and end in the film (kit.beats), which demo_trim.mjs reads to cut the short cut, Cut A and Cut B.
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluate_in_chrome } from "./rdp.mjs";
import * as scenes from "./demo_scenes.mjs";
import { create_kit, hide_debug_stripes, README_SETTINGS, shot_board, shot_caret, shot_form, shot_slider, shot_tab_finder, shot_theme, shot_which_key, write_demo_config } from "./demo_scenes.mjs";

// The nested output, filmed whole: Firefox fills it, and a terminal opened beside Firefox splits it in two.
const OUTPUT_REGION = "0,0 1920x1080";
const SEARCH_URLS = {
  ddg: "https://duckduckgo.com/?q=vim+cheat+sheet&ia=web",
  brave: "https://search.brave.com/images?q=desertfox&source=web",
};
// The keys of the rebind beat: the form lesson's "previous field" key, moved to a free one.
const REBIND_FROM = "[i";
const REBIND_TO = ",p";
// The filter that lists the old row and, after the save, the new one.
const REBIND_FILTER = "focus_field --prev";
const NEOVIM_TEXT = "Written in Neovim and sent back.";
const THEME_COMMAND = "set theme catppuccin";
const REFUSED_COMMAND = "desertfox run page.reload";
// The shot list's FILL IN for the editor window and the shell: one font size that reads in a 1080p film.
const TERMINAL_FONT = "monospace:size=15";

const SIGNIN_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Acme Cloud - Sign in</title>
<style>body{font-family:sans-serif;margin:0;background:#f4f5f7;color:#1c1e21}header{background:#12355b;color:#fff;padding:18px 40px;font-size:22px}main{max-width:560px;margin:40px auto;background:#fff;padding:32px;border-radius:8px}label{display:block;margin:16px 0 4px}input{width:100%;box-sizing:border-box;padding:10px;font-size:16px}button{margin-top:20px;padding:10px 24px;font-size:16px}p{line-height:1.6}footer a{margin-right:16px}</style></head>
<body><header>Acme Cloud</header><main><h1>Sign in</h1>
<form onsubmit="return false"><label for="signin-email">Email</label><input id="signin-email" type="email" autocomplete="off"><label for="signin-password">Password</label><input id="signin-password" type="password" autocomplete="off"><label for="signin-note">Message to support</label><textarea id="signin-note" rows="3" style="width:100%;box-sizing:border-box;font-size:16px"></textarea><button id="signin-go" type="button">Sign in</button></form>
<p><a href="#reset">Forgot your password?</a> <a href="#create">Create an account</a></p>
${Array.from({ length: 14 }, (_, index) => `<p>Section ${index + 1}. Acme Cloud keeps your files in sync across every device you own, with versions kept for thirty days and sharing links that you can turn off at any time.</p>`).join("\n")}
<footer><a href="#terms">Terms</a><a href="#privacy">Privacy</a><a href="#help">Help</a></footer></main></body></html>`;

// A second origin for the sign-in form: localhost, where the nested session's other pages sit on 127.0.0.1.
async function start_fixture_server() {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(SIGNIN_PAGE);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: server.address().port, close: () => server.close() };
}

// A failed take leaves a shot of the screen it stopped on, for the maintainer.
export async function run_take(context, options = {}) {
  try {
    await play_take(context, options);
  } catch (error) {
    await context.take_shot(join(process.env.DEMO_DEBUG_DIR ?? tmpdir(), "take_failed.png")).catch(() => undefined);
    throw error;
  }
}

async function play_take(context, { release_build = false }) {
  const { load_config_dir, in_background, in_active_tab, poll_until, press_keys, wait_cmdline, rdp, url_of, sleep: plain_sleep, spawn_client } = context;
  const kit = create_kit(context, { human: true, release_build });
  const { press, type, sleep, beat, end_beat } = kit;
  const stage = () => scenes.stage_dir;
  const fixture = await start_fixture_server();
  const signin_url = `http://localhost:${fixture.port}/signin`;

  // Setup, off camera: the config, the tabs and the window layout.
  const config_dir = write_demo_config(kit, `${README_SETTINGS}bridge = true\nbridge_share_tabs = true\n`);
  // The host starts this editor for <C-o>.
  writeFileSync(join(config_dir, "editor.toml"), `argv = ["foot", "-o", "main.font=${TERMINAL_FONT}", "-e", "nvim", "-u", "NONE", "-n", "{file}"]\n`);

  const hypr_dispatch = (command) => kit.run_client(["hyprctl", "dispatch", command]);
  const clients = async () => {
    const path = join(stage(), "clients.json");
    await kit.run_client(["sh", "-c", `hyprctl clients -j > ${path}`]);
    return JSON.parse(readFileSync(path, "utf8")).filter((client) => client.mapped);
  };
  const focus_class = async (window_class) => {
    const target = (await clients()).find((client) => client.class.startsWith(window_class));
    if (!target) throw new Error(`no ${window_class} window to focus`);
    await hypr_dispatch(`hl.dsp.focus({ window = "address:${target.address}" })`);
  };
  const wait_window = (window_class, what) => poll_until(what, async () => (await clients()).some((client) => client.class === window_class), { timeout_ms: 20000 });
  const exit_code_of = (argv) => new Promise((resolve) => spawn_client(argv, "check.log").once("exit", (code) => resolve(code)));
  // Firefox keeps the focus in the address bar after a script opens a page. Chrome code hands it to the page, off camera.
  const focus_content = () => evaluate_in_chrome(rdp, `Services.wm.getMostRecentWindow("navigator:browser").gBrowser.selectedBrowser.focus()`);

  // Firefox shows a survey bar at times. It moves the page down, so each switch clears it.
  const clear_notifications = () => evaluate_in_chrome(rdp, `(() => { for (const window of Services.wm.getEnumerator("navigator:browser")) window.gBrowser.getNotificationBox().removeAllNotifications(true); })()`);

  // A page takes keys once a counted F4 reaches its window. The release build has no page attribute for this, so each page gets a listener of its own.
  async function wait_takes_keys(run) {
    const read_count = () => run(`if (!view.desertfox_take_probe) { view.desertfox_take_probe = { count: 0 }; view.addEventListener("keydown", (event) => { if (event.key === "F4") view.desertfox_take_probe.count++; }, true); } return view.desertfox_take_probe.count;`);
    for (let attempt = 0; attempt < 25; attempt++) {
      const before = await read_count();
      await press_keys("-k", "F4");
      await plain_sleep(250);
      if ((await read_count()) > before) return;
    }
    throw new Error("the page took no key within 6 s");
  }
  const web = kit.view_tools((code) => in_active_tab(`(() => { const view = window; ${code} })()`));
  const practice = kit.view_tools(kit.in_view_of(`(browser.extension.getViews({ type: "tab" }).find((each) => each.location.pathname === "/home.html" && each.location.hash.includes("practice")) ?? null)`));
  const settings = kit.view_tools(kit.in_view_of(`(browser.extension.getViews({ type: "tab" }).find((each) => each.location.pathname === "/home.html" && each.location.hash.includes("settings")) ?? null)`));
  const web_ready = async () => {
    await poll_until("the content script of the page", async () => await kit.key_handler_up().catch(() => false), { timeout_ms: 45000 });
    await focus_content();
    await poll_until("the page to hold the focus", async () => await in_active_tab(`document.hasFocus()`).catch(() => false));
    await wait_takes_keys(web.run);
  };
  const view_ready = async (tools) => {
    await poll_until("the page to load", async () => await tools.run(`return !!view && view.document.readyState === "complete" && view.document.hasFocus() !== undefined;`).catch(() => false), { timeout_ms: 20000 });
    await focus_content();
    await poll_until("the page to hold the focus", async () => await tools.run(`return view.document.hasFocus();`).catch(() => false));
    await wait_takes_keys(tools.run);
  };

  const tab_matchers = {
    ddg: (url) => url.includes("duckduckgo.com"),
    brave: (url) => url.includes("search.brave.com"),
    practice: (url) => /home\.html#.*practice/.test(url),
    signin: (url) => url.startsWith(signin_url),
  };
  const ready_of = { ddg: web_ready, brave: web_ready, signin: web_ready, practice: () => view_ready(practice), settings: () => view_ready(settings) };
  const tab_rows = () => in_background(`browser.tabs.query({ currentWindow: true }).then((tabs) => tabs.map((tab) => ({ index: tab.index, active: tab.active, url: tab.url })))`);
  // J and K move one tab at a time, so the film shows each switch.
  async function go_to(kind) {
    const matches = tab_matchers[kind] ?? ((url) => url.includes(kind));
    let rows = await tab_rows();
    const target = rows.find((row) => matches(row.url));
    if (!target) throw new Error(`no ${kind} tab in ${JSON.stringify(rows)}`);
    while (!rows.find((row) => row.active && matches(row.url))) {
      const current = rows.find((row) => row.active);
      const before = current.index;
      await press(target.index > before ? "J" : "K");
      await poll_until(`the tab to change from ${before}`, async () => (await tab_rows()).find((row) => row.active)?.index !== before);
      rows = await tab_rows();
    }
    await clear_notifications();
    await (ready_of[kind] ?? ready_of.settings)();
  }

  // The bridge and the host answer from the private HOME, off camera, before the film starts.
  await hide_debug_stripes(kit);
  await kit.set_dark_mode();
  await in_background(`browser.tabs.update({ url: ${JSON.stringify(url_of("page", "demo_config"))} })`);
  await web_ready();
  await load_config_dir(config_dir);
  await poll_until("the bridge socket", async () => (await exit_code_of(["sh", "-c", `test -S "$XDG_RUNTIME_DIR/desertfox/bridge.sock"`])) === 0, { timeout_ms: 20000 });

  for (const url of [SEARCH_URLS.brave, `moz-extension://${await in_background(`new URL(browser.runtime.getURL("home.html")).host`)}/home.html#/practice`, signin_url]) {
    await in_background(`browser.tabs.create({ url: ${JSON.stringify(url)}, active: false })`);
  }
  await in_background(`(async () => { const [tab] = await browser.tabs.query({ active: true, currentWindow: true }); await browser.tabs.update(tab.id, { url: ${JSON.stringify(SEARCH_URLS.ddg)} }); })()`);
  await web_ready();
  await poll_until("the DuckDuckGo results", async () => await in_active_tab(`document.querySelectorAll("article").length > 3`).catch(() => false), { timeout_ms: 30000 });
  await plain_sleep(1500);
  // The shipped rows start item mode by themselves, and the key probe may have left it. The film starts from normal mode and shows I doing it.
  if ((await kit.item_badge()) === "ITEM") await press_keys("-k", "Escape");
  await poll_until("normal mode", async () => (await kit.item_badge()) === "NORMAL");
  await plain_sleep(800);

  kit.region = OUTPUT_REGION;
  kit.every_frame = true;
  const film_path = join(stage(), "take.mkv");
  const film = kit.start_film(film_path);
  await sleep(1500);

  // 0:00 Item mode on search results: walk down, open one, come back.
  await beat("item_ddg");
  await press("I");
  await kit.wait_item_mode();
  await sleep(900);
  await kit.walk_keys("jjk");
  await press("-k", "Return");
  await poll_until("the result to open", async () => !(await tab_rows()).find((row) => row.active).url.includes("duckduckgo.com"));
  await web_ready();
  await sleep(2000);
  const on_results = async () => (await tab_rows()).find((row) => row.active).url.includes("duckduckgo.com");
  // A key that a young page drops is pressed again once.
  await press("H");
  if (!(await poll_until("the results to come back", on_results, { timeout_ms: 6000, expected_timeout: true }).then(() => true, () => false))) await press("H");
  await poll_until("the results to come back", on_results);
  await sleep(1500);

  // 0:06 Item mode on an image grid.
  await beat("item_brave");
  if ((await kit.item_badge()) === "ITEM") await press("-k", "Escape");
  await go_to("brave");
  await poll_until("the image results", async () => await in_active_tab(`document.querySelectorAll("button.image-result").length > 8`).catch(() => false), { timeout_ms: 30000 });
  await sleep(800);
  if ((await kit.item_badge()) === "ITEM") await press("-k", "Escape");
  await press("I");
  await kit.wait_item_mode();
  await sleep(900);
  await kit.walk_keys("llljjhk");
  await press("-k", "Escape");
  await sleep(600);

  // 0:10 Drag a card to another column, then 0:16 move the slider.
  await beat("board");
  await go_to("practice");
  await kit.to_lesson("slider", "grab and drop");
  await shot_board(kit, { still_name: null });
  await beat("slider");
  await shot_slider(kit);

  // 0:20 Which-key: press and wait.
  await beat("which_key");
  await kit.to_lesson("which-key", "see every");
  await shot_which_key(kit, { help_panel: false, prefixes: ["g", ";"], still_name: null });

  // 0:28 Hints, then a sign-in box from another site.
  await beat("hints");
  await kit.to_lesson("hints", "pick anything");
  await practice.hint("f", "#practice-bell", 600);
  await sleep(1200);
  await go_to("signin");
  await press("f");
  await web.wait_mode("hint");
  await sleep(1200);
  await web.pick("#signin-email", 600);
  await poll_until("insert mode in the email box", async () => (await web.mode()) === "insert");
  await sleep(300);
  await type("ada@example.test");
  await sleep(600);
  await press("-k", "Escape");
  await sleep(600);

  // 0:36 The command line: completion, then one bad flag.
  await beat("cmdline");
  await press(":");
  await wait_cmdline((line) => line.open && line.focused, "the command line to open");
  await sleep(500);
  await type("open -");
  await wait_cmdline((line) => line.list_open, "the flag list");
  await sleep(1800);
  await type("-bogus");
  await sleep(700);
  await press("-k", "Return");
  await sleep(2500);
  await press("-k", "Escape");
  await sleep(500);

  // 0:45 One rebind through the Keys section of the settings page.
  await beat("rebind");
  await press(",s");
  await poll_until("the settings page", async () => await settings.run(`return !!view && view.document.querySelectorAll(".desertfox-keys-row").length > 20;`).catch(() => false), { timeout_ms: 20000 });
  await view_ready(settings);
  await sleep(800);
  await press("sh");
  await wait_cmdline((line) => line.open && line.focused, "the heading list to open");
  await sleep(250);
  await type("keys", 90);
  await sleep(500);
  await press("-k", "Return");
  await sleep(900);
  await press("f");
  await settings.wait_mode("hint");
  await settings.pick('[aria-label="Filter keys"]', 500);
  await poll_until("insert mode in the filter box", async () => (await settings.mode()) === "insert");
  await type(REBIND_FILTER, 90);
  await sleep(500);
  await press("-k", "Escape");
  await sleep(500);
  await press("f");
  await settings.wait_mode("hint");
  await settings.pick(`[aria-label="Edit ${REBIND_FROM} in normal mode"]`, 600);
  await poll_until("the capture box to hold the focus", async () => await settings.run(`return view.document.activeElement?.classList.contains("desertfox-keys-capture");`));
  await sleep(500);
  await type(REBIND_TO, 250);
  await poll_until("the new keys in the capture box", async () => (await settings.run(`return [...view.document.querySelectorAll(".desertfox-keys-editor .desertfox-keys-capture kbd")].map((kbd) => kbd.textContent).join("");`)) === REBIND_TO);
  await sleep(1500);
  await press("-k", "Return");
  await poll_until("the row to show the new keys", async () => await settings.run(`return !!view.document.querySelector(${JSON.stringify(`[aria-label="Edit ${REBIND_TO} in normal mode"]`)});`));
  await sleep(1500);
  // The capture box keeps the keys until it loses the focus. Escape ends the capture and leaves the saved row on screen.
  await press("-k", "Escape");
  await poll_until("the capture box to let go of the focus", async () => !(await settings.run(`return view.document.activeElement?.classList.contains("desertfox-keys-capture");`)));
  await sleep(1200);
  await go_to("practice");
  // The lessons read the keymap when the page loads, so a reload shows the new key.
  await press("r");
  await sleep(2500);
  await view_ready(practice);
  await kit.to_lesson("form", "fill in");
  await sleep(2500);

  // 1:00 Form fill.
  await beat("form_fill");
  await shot_form(kit);

  // 1:10 Caret mode: copy a sentence.
  await beat("caret");
  await kit.to_lesson("copy", "copy");
  await shot_caret(kit);

  // 1:20 Vim grammar: a count, a register, dot repeat.
  await beat("grammar");
  await go_to("signin");
  await press("3j");
  await sleep(700);
  await press('"ayy');
  await sleep(1200);
  const url_loads = () => in_background(`browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.status)`);
  await press('"app');
  await poll_until("the page to load again", async () => (await url_loads()) === "complete");
  await web_ready();
  await sleep(900);
  await press(".");
  await sleep(1800);

  // 1:30 Tab finder.
  await beat("tab_finder");
  await shot_tab_finder(kit, { query: "pract", url_part: "home.html#section=practice" });
  await view_ready(practice);
  await sleep(1000);

  // 1:40 Theme switch.
  await beat("theme");
  await shot_theme(kit, { typed: THEME_COMMAND, complete: false, command_line_still: null, theme_still: null });
  await sleep(1200);

  // 1:50 Text box in Neovim.
  await beat("neovim");
  await go_to("signin");
  await press("f");
  await web.wait_mode("hint");
  await sleep(900);
  await web.pick("#signin-note", 600);
  await poll_until("insert mode in the message box", async () => (await web.mode()) === "insert");
  await sleep(700);
  await press("-M", "ctrl", "o", "-m", "ctrl");
  await wait_window("foot", "the editor window");
  // Neovim drops the keys that arrive before its screen is up.
  await plain_sleep(3200);
  // <C-o> starts the editor in its normal mode, so the person presses i first.
  await press("i");
  await sleep(500);
  await type(NEOVIM_TEXT, 90);
  await sleep(700);
  await press("-k", "Escape");
  await sleep(300);
  await press(":wq\n");
  await poll_until("the text box to hold the editor text", async () => (await web.run(`return view.document.getElementById("signin-note").value;`)).includes(NEOVIM_TEXT), { timeout_ms: 20000 });
  await sleep(2000);
  await press("-k", "Escape");

  // 2:05 The shell command: a terminal beside Firefox lists tabs, switches one and meets a refused command.
  await beat("shell");
  spawn_client(["foot", "-o", `main.font=${TERMINAL_FONT}`, "-e", "bash", "--norc", "--noprofile", "-c", `export PATH="$HOME/.local/bin:$PATH" PS1='$ '; exec bash --norc --noprofile`], "shell.log");
  await wait_window("foot", "the terminal window");
  await sleep(1500);
  await hypr_dispatch(`hl.dsp.focus({ window = "class:foot" })`).catch(() => undefined);
  await type("desertfox tabs", 90);
  await sleep(500);
  await press("-k", "Return");
  await sleep(2800);
  await type("desertfox run tab.next", 90);
  await sleep(500);
  await press("-k", "Return");
  await sleep(2800);
  await type(REFUSED_COMMAND, 90);
  await sleep(500);
  await press("-k", "Return");
  await sleep(3500);
  end_beat();

  // wf-recorder stops on a new frame, which stop_film feeds with scrolling keys, so Firefox holds the focus for that.
  await focus_class("firefox");
  const film_seconds = await kit.stop_film(film, film_path);
  writeFileSync(join(stage(), "take.json"), JSON.stringify({ film_seconds, key_presses: kit.key_presses, beats: kit.beats }));
  fixture.close();
}
