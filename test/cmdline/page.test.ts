import { anything_ranked } from "../../src/shared/completion/anything.ts";
import { create_list_ops } from "../../src/cmdline/list_ops.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CMDLINE_STYLE } from "../../src/cmdline/style.ts";
import { NEOVIM_CMDLINE } from "../support/ui_style_files.ts";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { THEME_STORAGE_KEY, USER_CSS_STORAGE_KEY } from "../../src/shared/theme/apply.ts";
import { COMPILED_KEYMAP_STORAGE_KEY, COMPILED_KEYMAP_VERSION } from "../../src/shared/prefix_tree.ts";
import { STYLE_PLACEMENTS } from "../../src/shared/ui_style_placement.ts";

// The ticket the host got from the background and sends in `start`.
const TICKET = "issued-ticket";
const leaf = (id: string) => ({ kind: "leaf", steps: [{ invocation: { id }, runs_in: "content", count_rule: "ignore" }] });
const KEYMAP = {
  format_version: COMPILED_KEYMAP_VERSION,
  modes: { cmdline: { kind: "branch", children: { "<Enter>": leaf("cmdline.submit"), "<Escape>": leaf("mode.escape"), "<Tab>": leaf("cmdline.next_completion"), "<C-n>": leaf("cmdline.next_completion"), "<C-c>": leaf("cmdline.close"), "<C-u>": leaf("cmdline.clear") } } },
};
const OPENED = {
  history: ["open https://private.example"],
  sources: { search_engines: [], containers: [] },
  // A snippet only the background knows, and an alias to it from `command_aliases.toml`.
  commands: [
    { id: "my.jira", name: "jira", label: "Jira", intent: "" },
    { id: "my.move", name: "move", label: "Move", intent: "", params: [{ name: "offset", type: "int" }, { name: "wrap", type: "bool", default: false }] },
    { id: "my.fetch", name: "fetch", label: "Fetch", intent: "", params: [{ name: "url", type: "string", main: true }] },
  ],
  command_aliases: { j: "my.jira" },
  help_ids: ["my.jira"],
  prompt: ">> ",
  window_id: 10,
  all_windows: false,
  statusbar_widgets: ["url", "scroll", "tabs"],
  status: { url: "https://example.org/docs/page?q=1#top", tab_index: 1, tab_count: 4 },
  keys: { "my.jira": "gj" },
};

const USER_CSS = ".desertfox-cmdline { --desertfox-bg-core: red; }";

const TAB_COMMAND = { id: "tab.switch", name: "tab", label: "Switch tab", intent: "Switch tab.", params: [{ name: "tab", type: "string", rest: true, main: true, values: { from: "tabs" } }] };

// An element that keeps what the page puts in it.
function fake_element() {
  const element = {
    className: "",
    textContent: "",
    hidden: false,
    offsetHeight: 0,
    children: [] as unknown[],
    dataset: {} as Record<string, string>,
    style: { setProperty: () => {} },
    remove: () => {},
    // A stylesheet link goes before the theme sheet, and a loaded link holds its attributes.
    before: () => {},
    setAttribute: () => {},
    getAttribute: () => undefined,
    append: (...nodes: unknown[]) => void element.children.push(...nodes),
    replaceChildren: (...nodes: unknown[]) => void (element.children = nodes),
    listeners: {} as Record<string, (event: unknown) => void>,
    addEventListener: (type: string, listener: (event: unknown) => void) => void (element.listeners[type] = listener),
  };
  return element;
}

// Just enough DOM for the command line page. `head` records what is appended, `parent` what is posted to the web page.
type StorageListener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;
// `keys_chunk`: whether the keys panel script loads (the default) or fails. `keys_opens_on_prefix`: whether the stand-in panel shows for a held prefix at once, as the real one does after its delay.
// `theme`: the stored theme record, which carries the style name and `cmdline_position`. Absent reads as no record.
// `panel_start.held`: the answers to the page's ask for the keys the browser module held. Absent stands for a module that holds none.
// `list_chunk`: whether the list script loads at once (the default), fails, or waits for `land_list` or `fail_list`.
type PageSetup = { list_chunk?: "loads" | "fails" | "waits"; keys_chunk?: "loads" | "fails" | "fails_once"; keys_opens_on_prefix?: boolean; keymap?: unknown; panel_start?: { prefill: string; held?: () => Promise<string[]> }; with_tab_command?: boolean; without_prompt?: boolean; prompt?: string; widgets?: string[]; extra_commands?: unknown[]; list_modes?: unknown; run_answer?: (message: unknown) => Promise<unknown>; theme?: unknown };

async function load_page(t: TestContext, tag: string, { panel_start, list_chunk = "loads", keys_chunk = "loads", keys_opens_on_prefix = true, keymap = KEYMAP, with_tab_command = false, without_prompt = false, prompt: configured, widgets, extra_commands = [], list_modes, run_answer, theme }: PageSetup = {}) {
  // The classes on the body, as `toggle` left them.
  const body_classes = new Set<string>();
  // The body's data attributes: the place the page read, and `placed` once the host moved the frame.
  const body_data: Record<string, string> = {};
  const window_listeners: ((event: unknown) => void)[] = [];
  // The page window's other listeners, such as `blur`, by type.
  const other_window_listeners: Record<string, () => void> = {};
  let has_focus = false;
  const input_listeners: Record<string, (event: unknown) => void> = {};
  const to_parent: unknown[] = [];
  const opened_answer = { ...(without_prompt ? { ...OPENED, prompt: undefined } : { ...OPENED, ...(configured !== undefined && { prompt: configured }) }), ...(widgets && { statusbar_widgets: widgets }), ...(list_modes !== undefined && { list_modes }) };
  const head: { textContent: string }[] = [];
  // The script tags the page added, and what it asked of the keys panel, in order. `keys_shown` is what the stand-in says is shown.
  const script_tags: string[] = [];
  const keys_log: string[] = [];
  // The list script tags the page added, and the one that `list_chunk: "waits"` holds back.
  const list_tags: string[] = [];
  let waiting_list_tag: { onload?: () => void; onerror?: () => void } | undefined;
  const land_list = () => {
    (globalThis as Record<string, unknown>).desertfox_cmdline_list = { create_list_ops };
    waiting_list_tag?.onload?.();
  };
  const land_list_for = (element: { onload?: () => void }) => () => {
    (globalThis as Record<string, unknown>).desertfox_cmdline_list = { create_list_ops };
    element.onload?.();
  };
  const fail_list = () => waiting_list_tag?.onerror?.();
  delete (globalThis as Record<string, unknown>).desertfox_cmdline_list;
  let keys_shown: "all" | "prefix" | undefined;
  const stand_in_panel = () => ({
    show_all_: () => void (keys_log.push("all"), (keys_shown = "all")),
    follow_prefix_: (typed: string[] | undefined) => {
      keys_log.push(`prefix:${typed?.join("") ?? "-"}`);
      // The full panel stays while a prefix passes, as in the real panel.
      if (typed && keys_opens_on_prefix && keys_shown !== "all") keys_shown = "prefix";
      else if (!typed && keys_shown === "prefix") keys_shown = undefined;
    },
    close_: () => void (keys_log.push("close"), (keys_shown = undefined)),
    is_open_: () => keys_shown === "all",
    is_shown_: () => keys_shown !== undefined,
  });
  const storage_listeners: StorageListener[] = [];
  // Every message the page sends to the background, in order.
  const to_background: string[] = [];
  const sent: { type: string; command_id?: string; [field: string]: unknown }[] = [];
  // The `complete_items` asks that wait for the test to answer them.
  const item_asks: ((items: unknown[]) => void)[] = [];
  // The tab model ports the page opened. `deliver` plays a message from the background.
  const model_ports: { name: string; disconnected: boolean; posted: unknown[]; deliver: (message: unknown) => void; drop: () => void }[] = [];
  // Setting the value puts the caret at the end, as Firefox does.
  let value = "";
  // The page's root style, which the look hold sets while the theme and the style file load.
  const root_style = { visibility: "", opacity: "" };
  const input = {
    get value() {
      return value;
    },
    set value(next: string) {
      value = next;
      input.selectionStart = input.selectionEnd = next.length;
    },
    selectionStart: 0,
    selectionEnd: 0,
    focus_count: 0,
    // Firefox gives a hidden element no focus and throws nothing.
    is_active: false,
    focus: () => {
      input.focus_count++;
      if (root_style.visibility !== "hidden") input.is_active = true;
    },
    setSelectionRange(start: number, end: number) {
      input.selectionStart = start;
      input.selectionEnd = end;
    },
    addEventListener: (type: string, listener: (event: unknown) => void) => void (input_listeners[type] = listener),
    setRangeText(text: string, start: number, end: number) {
      value = value.slice(0, start) + text + value.slice(end);
      input.selectionStart = input.selectionEnd = start + text.length;
    },
  };
  const list = fake_element();
  const panel = fake_element();
  const note = fake_element();
  const status = fake_element();
  // Starts with the default that cmdline.html holds.
  const prompt = Object.assign(fake_element(), { textContent: "> " });
  // The panel page is its own top window and asks the background for its data. `release_panel_answer` lets that answer through, so a test can type first.
  let closes = 0;
  // Firefox draws a frame only when the test says so.
  const frames: (() => void)[] = [];
  const draw_frame = () => frames.splice(0).forEach((run) => run());
  let release_panel_answer = () => {};
  const panel_answer_gate = new Promise<void>((resolve) => void (release_panel_answer = resolve));
  const page_window = {
    close: () => void closes++,
    parent: { postMessage: (message: unknown) => void to_parent.push(message) },
    addEventListener: (type: string, listener: (event: unknown) => void) => void (type === "message" ? window_listeners.push(listener) : (other_window_listeners[type] = listener as () => void)),
  };
  if (panel_start) page_window.parent = page_window as never;
  Object.assign(globalThis, {
    requestAnimationFrame: (run: () => void) => void frames.push(run),
    window: page_window,
    document: {
      querySelector: (selector: string) => (selector === "#line" ? input : selector === "#list" ? list : selector === "#note" ? note : selector === ".desertfox-cmdline" ? panel : selector === ".desertfox-cmdline-prompt" ? prompt : selector === "#status" ? status : { textContent: "", hidden: true }),
      // The page listens for keys on the document. The fake sends them through the input's table.
      addEventListener: (type: string, listener: (event: unknown) => void) => void (input_listeners[type] = listener),
      body: { dataset: body_data, style: {}, classList: { toggle: (name: string, on: boolean) => void (on ? body_classes.add(name) : body_classes.delete(name)) } },
      hasFocus: () => has_focus,
      documentElement: { style: root_style },
      head: {
        append: (element: { textContent: string; src?: string; onload?: () => void; onerror?: () => void }) => {
          if (element.src === undefined) return void head.push(element);
          // The finder chunk is the real ranking, loaded at once.
          if (element.src === "cmdline_finder.js") {
            (globalThis as Record<string, unknown>).desertfox_cmdline_finder = { anything_ranked };
            return void queueMicrotask(() => element.onload?.());
          }
          if (element.src === "cmdline_list.js") {
            list_tags.push(element.src);
            if (list_chunk === "waits") return void (waiting_list_tag = element);
            if (list_chunk === "fails") return void queueMicrotask(() => element.onerror?.());
            return void queueMicrotask(land_list_for(element));
          }
          script_tags.push(element.src);
          if (keys_chunk === "fails" || (keys_chunk === "fails_once" && script_tags.length === 1)) return void queueMicrotask(() => element.onerror?.());
          (globalThis as Record<string, unknown>).desertfox_cmdline_keys = stand_in_panel;
          queueMicrotask(() => element.onload?.());
        },
      },
      createElement: fake_element,
    },
    browser: {
      runtime: {
        connect: ({ name }: { name: string }) => {
          const listeners: ((message: unknown) => void)[] = [];
          const drop_listeners: (() => void)[] = [];
          const model_port = {
            name,
            disconnected: false,
            posted: [] as unknown[],
            // The background closes the port, for example when the opener check fails.
            drop: () => drop_listeners.forEach((listener) => listener()),
            // A disconnected port delivers nothing, as in Firefox.
            deliver: (message: unknown) => !model_port.disconnected && listeners.forEach((listener) => listener(message)),
          };
          model_ports.push(model_port);
          return { postMessage: (message: unknown) => void model_port.posted.push(message), disconnect: () => void (model_port.disconnected = true), onMessage: { addListener: (listener: (message: unknown) => void) => void listeners.push(listener) }, onDisconnect: { addListener: (listener: () => void) => void drop_listeners.push(listener) } };
        },
        getURL: (path: string) => `https://extension.test/${path}`,
        // The background answers only the ticket it issued.
        sendMessage: async (message: { type: string; ticket?: string }) => {
          to_background.push(message.type);
          sent.push(message);
          if (message.type === "open_panel_cmdline") {
            await panel_answer_gate;
            return { ...opened_answer, text: panel_start?.prefill ?? "", mode: "normal", place: "bottom", ...(panel_start?.held && { holds_keys: true }) };
          }
          if (message.type === "take_panel_keys") return panel_start?.held?.();
          if (message.type === "run" && run_answer) return run_answer(message);
          if (message.type === "complete_items") return new Promise((resolve) => void item_asks.push((items) => resolve({ items })));
          if (message.type === "open_cmdline" && message.ticket === TICKET && (with_tab_command || extra_commands.length > 0)) return { ...opened_answer, commands: [...OPENED.commands, ...(with_tab_command ? [TAB_COMMAND] : []), ...extra_commands] };
          return message.type === "open_cmdline" && message.ticket === TICKET ? opened_answer : undefined;
        },
      },
      storage: { local: { get: async () => ({ [COMPILED_KEYMAP_STORAGE_KEY]: keymap, [USER_CSS_STORAGE_KEY]: USER_CSS, ...(theme !== undefined && { [THEME_STORAGE_KEY]: theme }) }) }, onChanged: { addListener: (listener: StorageListener) => void storage_listeners.push(listener) } },
    },
    // `commands.json` holds only the built-in commands.
    fetch: async () => ({ json: async () => ({ format_version: 1, commands: [] }) }),
  });
  const page_url = new URL("../../src/cmdline/page.ts", import.meta.url).href;
  await import(`${page_url}?${tag}`);
  if (!panel_start) await until(() => to_parent.length === 1);

  const ports: MessagePort[] = [];
  t.after(() => ports.forEach((port) => port.close()));
  t.after(() => void delete (globalThis as Record<string, unknown>).desertfox_cmdline_keys);
  // Posts a start the way the host does, or the way a page script can, and returns the end the sender keeps.
  const post_start = (ticket: string | undefined, text: string, tokens: string[] = [], extra: Record<string, unknown> = {}) => {
    const channel = new MessageChannel();
    ports.push(channel.port1, channel.port2);
    const received: unknown[] = [];
    channel.port1.onmessage = (event) => void received.push(event.data);
    const data = { desertfox_cmdline: { kind: "start", ticket, text, tokens, ...extra } };
    for (const listener of window_listeners) listener({ data, source: page_window.parent, ports: [channel.port2] });
    // Resolves once the page took this start and said `opened`.
    const opened = () => until(() => received.some((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "opened"));
    const submits = () => received.filter((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "submit");
    return { port: channel.port1, received, opened, submits };
  };
  const press_enter = () => input_listeners.keydown!({ isTrusted: true, isComposing: false, key: "Enter", code: "Enter", preventDefault: () => {} });
  // Returns whether the page cancelled the key, which keeps the browser from acting on it.
  const press = (key: string, modifiers: { ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean } = {}) => {
    let cancelled = false;
    input_listeners.keydown!({ isTrusted: true, isComposing: false, key, code: key, ...modifiers, preventDefault: () => void (cancelled = true) });
    return cancelled;
  };
  // `blur: false` is a focus move that Firefox reports with no blur: a frame of another site taking the focus.
  const set_focus = (focused: boolean, { blur = true } = {}) => {
    has_focus = focused;
    if (!focused && blur) other_window_listeners.blur?.();
  };
  return { draw_frame, frames, close_count: () => closes, release_panel_answer, root_style, body_classes, body_data, set_focus, input, input_listeners, list, panel, note, prompt, status, to_parent, to_background, sent, item_asks, model_ports, head, storage_listeners, post_start, press_enter, press, script_tags, list_tags, land_list, fail_list, keys_log, keys_is_open: () => keys_shown !== undefined };
}

// Port messages arrive on a later turn, and later still on a busy machine.
async function until(condition: () => boolean): Promise<void> {
  for (let waited = 0; !condition() && waited < 6000; waited += 5) await new Promise((resolve) => setTimeout(resolve, 5));
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const submit_of = (id: string) => [{ desertfox_cmdline: { kind: "submit", invocation: { id } } }];

test("a start with a ticket the background refuses gets nothing, and the host's start still opens the line", async (t) => {
  const { input, post_start } = await load_page(t, "forged_start");
  // A page script posts first, without a ticket and with a guess.
  const forged = [post_start(undefined, "forged"), post_start("guess", "forged")];
  const host = post_start(TICKET, "real");
  await host.opened();
  post_start(TICKET, "late");
  await settle();
  assert.equal(input.value, "real");
  assert.deepEqual(forged.map((site) => site.received), [[], []]);
});

test("a submit goes over the host's port and never to the web page", async (t) => {
  const { to_parent, post_start, press_enter } = await load_page(t, "no_leak");
  const host = post_start(TICKET, "jira");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  press_enter();
  await until(() => host.submits().length === 1);
  assert.deepEqual(to_parent, [{ desertfox_cmdline: { kind: "ready" } }]);
  assert.deepEqual(host.submits(), submit_of("my.jira"));
});

test("the prompt shows the configured text", async (t) => {
  const { prompt, post_start } = await load_page(t, "prompt_text");
  await post_start(TICKET, "j").opened();
  assert.equal(prompt.textContent, OPENED.prompt);
});

test("the caret preset keeps the page default text and style", async (t) => {
  const { prompt, post_start } = await load_page(t, "prompt_caret", { prompt: "caret" });
  await post_start(TICKET, "j").opened();
  assert.deepEqual([prompt.textContent, prompt.className], ["> ", ""]);
});

test("the colon preset shows a colon with the colon class", async (t) => {
  const { prompt, post_start } = await load_page(t, "prompt_colon", { prompt: "colon" });
  await post_start(TICKET, "j").opened();
  assert.deepEqual([prompt.textContent, prompt.className.trim()], [":", "desertfox-cmdline-prompt-colon"]);
});

test("the colon class styles the prompt in the primary color with the old gap", () => {
  assert.match(NEOVIM_CMDLINE.match(/\.desertfox-cmdline-prompt-colon \{([^}]*)\}/)![1]!, /color: var\(--desertfox-primary\)/);
  assert.match(CMDLINE_STYLE.match(/\.desertfox-cmdline-prompt-colon \{([^}]*)\}/)![1]!, /margin-right: \.5rem/);
});

test("the prompt keeps the page default when no prompt is configured", async (t) => {
  const { prompt, post_start } = await load_page(t, "prompt_default", { without_prompt: true });
  await post_start(TICKET, "j").opened();
  assert.equal(prompt.textContent, "> ");
});

test("a configured alias resolves, and the user CSS loads after the theme sheet", async (t) => {
  const { head, post_start, press_enter } = await load_page(t, "alias_css");
  const host = post_start(TICKET, "j");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  press_enter();
  await until(() => host.submits().length === 1);
  assert.deepEqual(host.submits(), submit_of("my.jira"));
  assert.deepEqual(head.map((element) => element.textContent), ["", USER_CSS]);
});

test("a user CSS change while the line is open reaches the page", async (t) => {
  const { head, storage_listeners, post_start } = await load_page(t, "css_change");
  await post_start(TICKET, "j").opened();
  storage_listeners.forEach((listener) => listener({ [USER_CSS_STORAGE_KEY]: { newValue: ".desertfox-cmdline { color: blue; }" } }, "local"));
  assert.equal(head[1]!.textContent, ".desertfox-cmdline { color: blue; }");
});

test("a copy that a site embedded itself, with a ticket it made up, sends no history over the site's port", async (t) => {
  // The site learned the extension origin from an earlier `ready`, embedded cmdline.html and sends its own start.
  const { post_start } = await load_page(t, "embedded_copy");
  const site = post_start("made-up", "", ["<ArrowUp>", "<Enter>"]);
  site.port.postMessage({ desertfox_cmdline: { kind: "token", token: "<ArrowUp>" } });
  site.port.postMessage({ desertfox_cmdline: { kind: "token", token: "<Enter>" } });
  await settle();
  assert.deepEqual(site.received, []);
});

test("keys the host forwarded before the page opened are typed once it has", async (t) => {
  const { input, post_start } = await load_page(t, "queued_tokens");
  const host = post_start(TICKET, "open");
  host.port.postMessage({ desertfox_cmdline: { kind: "token", token: "<Space>" } });
  host.port.postMessage({ desertfox_cmdline: { kind: "token", token: "x" } });
  await until(() => input.value === "open x");
  assert.equal(input.value, "open x");
});

test("Left then Backspace typed during the load edit before the caret", async (t) => {
  const { input, post_start } = await load_page(t, "edit_keys");
  await post_start(TICKET, "open x", ["<ArrowLeft>", "<Backspace>"]).opened();
  assert.equal(input.value, "openx");
});

test("a stored keymap with no cmdline mode still lets Enter submit", async (t) => {
  const { post_start, press_enter } = await load_page(t, "no_cmdline_mode", { keymap: { ...KEYMAP, modes: {} } });
  const host = post_start(TICKET, "jira");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  press_enter();
  await until(() => host.submits().length === 1);
  assert.deepEqual(host.submits(), submit_of("my.jira"));
});

test("the page answers the host's check after a frame load", async (t) => {
  const { post_start } = await load_page(t, "check");
  const host = post_start(TICKET, "");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "check" } });
  await until(() => host.received.length === 2);
  assert.deepEqual(host.received.at(-1), { desertfox_cmdline: { kind: "here" } });
});

test("an Enter typed in the frame waits for the keys the host forwarded before it", async (t) => {
  const { post_start, press_enter } = await load_page(t, "key_order");
  const host = post_start(TICKET, "jir");
  await host.opened();
  // The host forwarded "a", then moved focus, and the user's Enter reached the frame before "a" left the port.
  host.port.postMessage({ desertfox_cmdline: { kind: "token", token: "a" } });
  press_enter();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await until(() => host.submits().length === 1);
  assert.deepEqual(host.submits(), submit_of("my.jira"));
});

const late_keys_of = (received: unknown[]) => received.map((data) => (data as { desertfox_cmdline: { kind: string; tokens?: string[] } }).desertfox_cmdline).find((message) => message.kind === "drained")?.tokens;

test("keys that reach the frame after Enter are typed nowhere and go back to the host once the frame lost the focus", async (t) => {
  const { input, post_start, press_enter, press, set_focus } = await load_page(t, "late_keys");
  const host = post_start(TICKET, "jira");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  set_focus(true);
  await settle();
  press_enter();
  // Race: the user typed on while the host moved the focus back to the page.
  press("j");
  press("x");
  host.port.postMessage({ desertfox_cmdline: { kind: "drain" } });
  await settle();
  assert.equal(input.value, "jira");
  // Race: a key already on its way to the frame arrives before the blur, so the answer waits for it.
  assert.equal(late_keys_of(host.received), undefined);
  press("k");
  set_focus(false);
  await until(() => late_keys_of(host.received) !== undefined);
  assert.deepEqual([host.submits(), late_keys_of(host.received)], [submit_of("my.jira"), ["j", "x", "k"]]);
});

test("a frame of another site that takes the focus with no blur still gets the late keys back once the page lost the focus", async (t) => {
  const { post_start, press_enter, press, set_focus } = await load_page(t, "late_keys_no_blur");
  const host = post_start(TICKET, "jira");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  set_focus(true);
  await settle();
  press_enter();
  press("j");
  host.port.postMessage({ desertfox_cmdline: { kind: "drain" } });
  await settle();
  assert.equal(late_keys_of(host.received), undefined);
  press("k");
  set_focus(false, { blur: false });
  await until(() => late_keys_of(host.received) !== undefined);
  assert.deepEqual(late_keys_of(host.received), ["j", "k"]);
  // The blur that may still come later answers nothing a second time.
  set_focus(false);
  await settle();
  assert.equal(host.received.filter((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "drained").length, 1);
});

test("a forwarded Enter ends the line, so keys typed in the frame before the host said focused go back as late keys", async (t) => {
  const { post_start, press } = await load_page(t, "late_keys_before_focused");
  const host = post_start(TICKET, "jira", ["<Enter>"]);
  await host.opened();
  press("j");
  host.port.postMessage({ desertfox_cmdline: { kind: "drain" } });
  await until(() => late_keys_of(host.received) !== undefined);
  assert.deepEqual([host.submits(), late_keys_of(host.received)], [submit_of("my.jira"), ["j"]]);
});

test("Ctrl-C closes the line when no text is selected and is left to the browser to copy when text is selected", async (t) => {
  const { input, post_start, press } = await load_page(t, "ctrl_c_close");
  const host = post_start(TICKET, "open here");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await settle();
  const closes = () => host.received.filter((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "close").length;
  input.setSelectionRange(2, 6);
  assert.deepEqual([press("c", { ctrlKey: true }), closes()], [false, 0]);
  input.setSelectionRange(4, 4);
  assert.equal(press("c", { ctrlKey: true }), true);
  await until(() => closes() === 1);
  assert.equal(closes(), 1);
});

test("the one-shot normal prefix closes the line, drops its text and goes back to the host ahead of the keys after it", async (t) => {
  const keymap = { ...KEYMAP, modes: { ...KEYMAP.modes, browser: { kind: "branch", children: { "<A-o>": { ...leaf("mode.normal_once"), any_mode: true } } } } };
  const { post_start, press } = await load_page(t, "normal_once", { keymap });
  const host = post_start(TICKET, "jira", ["<A-o>"]);
  await host.opened();
  press("j");
  host.port.postMessage({ desertfox_cmdline: { kind: "drain" } });
  await until(() => late_keys_of(host.received) !== undefined);
  assert.deepEqual([host.submits(), late_keys_of(host.received)], [[], ["<A-o>", "j"]]);
  assert.ok(host.received.some((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "close"));
});

test("the one-shot normal prefix drops the keys held for rows before it, so the page gets only the prefix and the keys after it", async (t) => {
  const keymap = { ...KEYMAP, modes: { ...KEYMAP.modes, browser: { kind: "branch", children: { "<A-o>": { ...leaf("mode.normal_once"), any_mode: true } } } } };
  const page = await load_page(t, "normal_once_held", { keymap, extra_commands: [OPEN_COMMAND] });
  const host = page.post_start(TICKET, "open git");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await until(() => page.model_ports.some((port) => port.name === "desertfox_rank" && port.posted.length > 0));
  // Tab waits for the rows, and D waits behind it: both are line keys typed before the prefix.
  page.press("Tab");
  page.press("D");
  page.press("o", { altKey: true });
  page.press("j");
  host.port.postMessage({ desertfox_cmdline: { kind: "drain" } });
  await until(() => late_keys_of(host.received) !== undefined);
  assert.deepEqual(late_keys_of(host.received), ["<A-o>", "j"]);
});

test("Enter on a command that lacks a value shows the error, keeps the line open and sends nothing", async (t) => {
  const { input, to_background, post_start, press_enter } = await load_page(t, "precheck_missing");
  const host = post_start(TICKET, "fetch ");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  press_enter();
  await settle();
  assert.deepEqual(host.submits(), []);
  // Nothing but the one ticket redemption: no history record, no run, no close.
  assert.deepEqual(to_background, ["open_cmdline"]);
  assert.equal(host.received.filter((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "close").length, 0);
  assert.equal(input.value, "fetch ");
});

test("after the missing value is typed, the same open line submits once", async (t) => {
  const { input, to_background, post_start, press_enter } = await load_page(t, "precheck_then_valid");
  const host = post_start(TICKET, "fetch ");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  press_enter();
  await settle();
  host.port.postMessage({ desertfox_cmdline: { kind: "token", token: "x" } });
  await until(() => input.value === "fetch x");
  press_enter();
  await until(() => host.submits().length === 1);
  await settle();
  assert.equal(host.submits().length, 1);
  assert.deepEqual(to_background, ["open_cmdline", "record_cmdline"]);
});

test("an empty value on a required param without a default counts as missing", async (t) => {
  const { to_background, post_start, press_enter } = await load_page(t, "precheck_empty");
  const host = post_start(TICKET, "move --offset=");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  press_enter();
  await settle();
  assert.deepEqual(host.submits(), []);
  assert.deepEqual(to_background, ["open_cmdline"]);
});

test("the list shows every command when the line opens, and the host hears the height the panel needs", async (t) => {
  const { list, panel, post_start } = await load_page(t, "list_on_open");
  panel.offsetHeight = 140;
  const host = post_start(TICKET, "");
  await host.opened();
  assert.equal(list.children.length, OPENED.commands.length);
  assert.equal(list.hidden, false);
  const resizes = host.received.filter((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "resize");
  assert.deepEqual(resizes, [{ desertfox_cmdline: { kind: "resize", height: 140 } }]);
});

test("the line asks for the keys of the mode it opened from and shows the keys the background sent", async (t) => {
  const { list, sent, post_start } = await load_page(t, "keys_column");
  const host = post_start(TICKET, "", [], { mode: "item" });
  await host.opened();
  assert.equal((sent.find((message) => message.type === "open_cmdline") as { mode?: string }).mode, "item");
  const keys_cell = (row: unknown) => (row as { children: { className: string; textContent: string }[] }).children.find((child) => child.className === "desertfox-cmdline-keys")?.textContent;
  assert.deepEqual(list.children.map(keys_cell).filter(Boolean), ["gj"]);
});

test("Tab previews a command in the line and Enter submits what the line shows", async (t) => {
  const { input, post_start, press, press_enter } = await load_page(t, "tab_then_enter");
  const host = post_start(TICKET, "");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await settle();
  press("Tab");
  assert.equal(input.value, "fetch ");
  press("Tab");
  assert.equal(input.value, "jira");
  press_enter();
  await until(() => host.submits().length === 1);
  assert.deepEqual(host.submits(), submit_of("my.jira"));
});

test("a page that never redeemed a ticket asks the background for no tabs and opens no model port, even with a tab line prefilled", async (t) => {
  const { to_background, item_asks, model_ports, post_start } = await load_page(t, "unredeemed_asks_nothing", { with_tab_command: true });
  const forged = [post_start(undefined, "tab "), post_start("guess", "tab ")];
  await settle();
  assert.deepEqual(to_background, ["open_cmdline", "open_cmdline"]);
  assert.deepEqual(item_asks, []);
  assert.deepEqual(model_ports, []);
  assert.deepEqual(forged.map((site) => site.received), [[], []]);
});

test("a line with no tab subject opens no model port", async (t) => {
  const { model_ports, post_start } = await load_page(t, "plain_line_no_port", { with_tab_command: true });
  const host = post_start(TICKET, "open ");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await settle();
  assert.deepEqual(model_ports, []);
});

const ROW = { id: 1, window_id: 10, index: 0, title: "Alpha", url: "https://alpha.test/", favicon_url: "", site: "alpha.test", pinned: false, muted: false, audible: false, discarded: false, active: false, previous: false, window_number: 1, split_id: -1, container: "", container_name: "", container_color: "", container_icon: "" };

test("the first tab read opens one model port, the list shows the snapshot, and a patch redraws without a keypress", async (t) => {
  const { list, to_background, model_ports, post_start, press } = await load_page(t, "tabs_arrive", { with_tab_command: true });
  const host = post_start(TICKET, "tab ");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await until(() => model_ports.length === 1);
  press("a");
  assert.deepEqual(model_ports.map((port) => port.name), ["desertfox_tab_model"]);
  assert.equal(to_background.filter((type) => type === "complete_items").length, 0);
  assert.equal(list.children.length, 0);
  model_ports[0]!.deliver({ type: "snapshot", rev: 0, tabs: [ROW], groups: [] });
  await until(() => list.children.length === 1);
  assert.equal(list.children.length, 1);
  model_ports[0]!.deliver({ type: "patch", rev: 1, upserts: [{ ...ROW, id: 2, index: 1, title: "Alpine" }], removed: [] });
  await until(() => list.children.length === 2);
  assert.equal(list.children.length, 2);
  assert.equal(model_ports.length, 1);
});

test("a patch that skips a number asks for a snapshot once", async (t) => {
  const { model_ports, post_start } = await load_page(t, "tabs_gap", { with_tab_command: true });
  const host = post_start(TICKET, "tab ");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await until(() => model_ports.length === 1);
  model_ports[0]!.deliver({ type: "snapshot", rev: 0, tabs: [ROW], groups: [] });
  model_ports[0]!.deliver({ type: "patch", rev: 3, upserts: [], removed: [] });
  model_ports[0]!.deliver({ type: "patch", rev: 4, upserts: [], removed: [] });
  assert.deepEqual(model_ports[0]!.posted, [{ type: "resync" }]);
});

test("a port the background closes before any snapshot leaves the loading state with a note", async (t) => {
  const { model_ports, post_start, note } = await load_page(t, "tabs_port_dropped", { with_tab_command: true });
  const host = post_start(TICKET, "tab ");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await until(() => model_ports.length === 1);
  model_ports[0]!.drop();
  await settle();
  assert.equal(model_ports.length, 1);
  assert.equal(note.textContent, "could not read the tabs");
});

test("the model port closes with the line", async (t) => {
  const { model_ports, post_start, press_enter } = await load_page(t, "tabs_port_closes", { with_tab_command: true });
  const host = post_start(TICKET, "tab a");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await until(() => model_ports.length === 1);
  press_enter();
  await until(() => host.submits().length === 1);
  assert.equal(model_ports[0]!.disconnected, true);
});

test("a snapshot sent after the line submitted never arrives", async (t) => {
  const { list, model_ports, post_start, press_enter } = await load_page(t, "tabs_after_close", { with_tab_command: true });
  const host = post_start(TICKET, "tab a");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await until(() => model_ports.length === 1);
  press_enter();
  await until(() => host.submits().length === 1);
  const drawn = list.children.length;
  model_ports[0]!.deliver({ type: "snapshot", rev: 0, tabs: [ROW], groups: [] });
  await settle();
  assert.equal(list.children.length, drawn);
});

test("a refocus from the host focuses the input and leaves the caret and selection alone", async (t) => {
  const { input, post_start } = await load_page(t, "refocus");
  const host = post_start(TICKET, "open here");
  await host.opened();
  input.setSelectionRange(2, 6);
  const before = input.focus_count;
  host.port.postMessage({ desertfox_cmdline: { kind: "refocus" } });
  await until(() => input.focus_count === before + 1);
  assert.deepEqual([input.focus_count, input.value, input.selectionStart, input.selectionEnd], [before + 1, "open here", 2, 6]);
});

test("the input takes the focus while the style file is still loading, because the page is held transparent and not hidden", async (t) => {
  const { input, root_style, post_start } = await load_page(t, "focus_while_held");
  const host = post_start(TICKET, "open here");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await until(() => input.focus_count >= 2);
  assert.equal(input.is_active, true, "the input is not the active element");
  assert.equal(root_style.visibility, "", "a hidden page takes no focus in Firefox");
  assert.equal(root_style.opacity, "0", "the page is still held");
});

test("text typed in the panel before its line starts is kept after the start text the line opens with", async (t) => {
  const { input, release_panel_answer } = await load_page(t, "panel_early_text", { panel_start: { prefill: "tab " } });
  input.value = "ab";
  release_panel_answer();
  await until(() => input.value === "tab ab");
  assert.equal(input.value, "tab ab");
});

// The panel page with the module's held keys: `answer` settles the page's ask. The page's age moves only by `grow_to`, and starts past Firefox's limit unless it is `young`.
async function held_panel(t: TestContext, tag: string, { prefill = "", young = false } = {}) {
  let answer!: (tokens: string[]) => void;
  const answered = new Promise<string[]>((resolve) => void (answer = resolve));
  Object.defineProperty(performance, "timing", { configurable: true, value: { domLoading: performance.timeOrigin } });
  let age_ms = young ? 0 : 1000;
  t.mock.method(performance, "now", () => age_ms);
  t.after(() => void Reflect.deleteProperty(performance, "timing"));
  const page = await load_page(t, tag, { panel_start: { prefill, held: () => answered } });
  page.release_panel_answer();
  await until(() => page.frames.length > 0);
  const asks = () => page.to_background.filter((type) => type === "take_panel_keys").length;
  const draw = async (count: number) => {
    for (let drawn = 0; drawn < count; drawn++) {
      page.draw_frame();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return { ...page, answer, asks, draw, grow_to: (ms: number) => void (age_ms = ms) };
}

test("the panel's page asks for the held keys once, after 4 frames, and runs them before a key that reached it meanwhile", async (t) => {
  const { input, press, asks, draw, answer, frames } = await held_panel(t, "held_order", { prefill: "tab " });
  await draw(3);
  assert.equal(asks(), 0, "Firefox may still drop the page's keys");
  await draw(1);
  assert.equal(asks(), 1);
  assert.equal((globalThis as unknown as { document: { title?: string } }).document.title, undefined, "Escape is still Firefox's");
  assert.equal(press("c"), true, "a key that overtook the held ones waits");
  assert.equal(input.value, "tab ");
  answer(["a", "x", "<Backspace>", "b"]);
  await until(() => input.value === "tab abc");
  assert.equal(input.value, "tab abc");
  assert.equal((globalThis as unknown as { document: { title?: string } }).document.title, "1");
  assert.equal(press("d"), false, "the line takes its keys itself now");
  assert.deepEqual([asks(), frames.length], [1, 0]);
});

test("a page younger than Firefox's limit asks for the held keys only once it is old enough", async (t) => {
  const { asks, draw, grow_to } = await held_panel(t, "held_young", { young: true });
  await draw(6);
  assert.equal(asks(), 0);
  grow_to(100);
  await draw(1);
  assert.equal(asks(), 0);
  grow_to(120);
  await draw(1);
  assert.equal(asks(), 1);
});

test("a held command with its Enter runs once, and a key behind the Enter runs nothing", async (t) => {
  const { sent, press, draw, answer, close_count } = await held_panel(t, "held_enter");
  await draw(4);
  press("z");
  answer([..."jira", "<Enter>", "q"]);
  await until(() => close_count() > 0);
  await settle();
  const runs = sent.filter(({ type }) => type === "run") as unknown as { invocations: { id: string }[] }[];
  assert.deepEqual(runs.map(({ invocations }) => invocations.map(({ id }) => id)), [["my.jira"]]);
});

test("a module that holds no keys leaves the page as it was: it asks for none and takes keys at once", async (t) => {
  const { release_panel_answer, press, to_background, frames, input } = await load_page(t, "held_none", { panel_start: { prefill: "tab " } });
  release_panel_answer();
  await until(() => input.value === "tab ");
  assert.equal(press("a"), false);
  assert.deepEqual([to_background.includes("take_panel_keys"), frames.length], [false, 0]);
});

// A click target the way the page reads it: the name cell with a help id, or an item with its index.
const click_on_name = (help: string) => ({ target: { closest: (selector: string) => (selector === ".desertfox-cmdline-link" ? { dataset: { help } } : undefined) } });
const click_on_item = (index: number) => ({ target: { closest: (selector: string) => (selector === "[data-index]" ? { dataset: { index: String(index) } } : undefined) } });

test("a click on a command name asks for its help and closes the line", async (t) => {
  const { list, sent, post_start } = await load_page(t, "click_help");
  const host = post_start(TICKET, "ji");
  await host.opened();
  list.listeners.click!(click_on_name("my.jira"));
  await until(() => sent.some((message) => message.type === "open_help"));
  assert.deepEqual(sent.filter((message) => message.type === "open_help"), [{ type: "open_help", command_id: "my.jira" }]);
  await until(() => host.received.some((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "close"));
  assert.ok(host.received.some((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "close"));
});

test("a click elsewhere on a row picks it by absolute index and sends no help request", async (t) => {
  const { input, list, sent, post_start } = await load_page(t, "click_pick");
  await post_start(TICKET, "").opened();
  list.listeners.click!(click_on_item(1));
  assert.equal(input.value, "jira");
  assert.equal(sent.some((message) => message.type === "open_help"), false);
});

test("a press on the list keeps the focus in the input", async (t) => {
  const { list, post_start } = await load_page(t, "mousedown");
  await post_start(TICKET, "").opened();
  let prevented = false;
  list.listeners.mousedown!({ preventDefault: () => void (prevented = true) });
  assert.equal(prevented, true);
});

// What the status area shows: the text of each child span, its title and its color class.
type StatusSpan = { textContent: string; title?: string; className: string };
const shown_widgets = (status: ReturnType<typeof fake_element>) => (status.children as StatusSpan[]).map((span) => [span.textContent, span.title, span.className]);

test("the status area shows the widgets in the setting's order, from the snapshots of the open", async (t) => {
  const { status, post_start } = await load_page(t, "status_order");
  const host = post_start(TICKET, "", [], { scroll: { top: 300, max: 600 } });
  await host.opened();
  assert.deepEqual(shown_widgets(status), [
    ["example.org/docs/page", "https://example.org/docs/page?q=1#top", "desertfox-cmdline-status-ok"],
    ["50%", undefined, ""],
    ["[2/4]", undefined, ""],
  ]);
  assert.equal(status.hidden, false);
});

test("a reordered setting reorders the widgets, and an empty one hides the area", async (t) => {
  const reordered = await load_page(t, "status_reordered", { widgets: ["tabs", "scroll"] });
  const first = reordered.post_start(TICKET, "", [], { scroll: { top: 0, max: 600 } });
  await first.opened();
  assert.deepEqual(shown_widgets(reordered.status).map(([text]) => text), ["[2/4]", "Top"]);

  const empty = await load_page(t, "status_empty", { widgets: [] });
  await empty.post_start(TICKET, "").opened();
  assert.equal(empty.status.hidden, true);
});

test("a page with no scrolling element reads as All", async (t) => {
  const { status, post_start } = await load_page(t, "status_all", { widgets: ["scroll"] });
  await post_start(TICKET, "", [], { scroll: null }).opened();
  assert.deepEqual(shown_widgets(status).map(([text]) => text), ["All"]);
});

test("a search line shows no widgets", async (t) => {
  const { status, post_start } = await load_page(t, "status_search");
  await post_start(TICKET, "", [], { search: "forward", scroll: { top: 1, max: 600 } }).opened();
  assert.deepEqual(status.children, []);
});

// The shipped Tab, which starts list mode on rows that have actions, and the shipped Alt+Down and Shift+Enter.
const INTO_LIST_KEYMAP = { ...KEYMAP, modes: { ...KEYMAP.modes, cmdline: { kind: "branch", children: { ...(KEYMAP.modes.cmdline as { children: Record<string, unknown> }).children, "<Tab>": { kind: "leaf", steps: [{ invocation: { id: "cmdline.next_completion", args: { into_list: true } }, runs_in: "content", count_rule: "ignore" }] }, "<A-ArrowDown>": leaf("cmdline.next_completion"), "<S-Enter>": { kind: "leaf", steps: [{ invocation: { id: "cmdline.submit", args: { where: "tab" } }, runs_in: "content", count_rule: "ignore" }] } } } } };
const OPEN_COMMAND = { id: "open.url", name: "open", label: "Open", intent: "Open a page.", params: [{ name: "url", type: "string", rest: true, main: true, values: { from: "open" } }] };
const FINDER_COMMAND = { id: "open.anything", name: "anything", label: "Find anything", intent: "Find a page.", params: [{ name: "query", type: "string", rest: true, main: true, values: { from: "anything" } }] };
const ranked_row = (name: string, url: string, extra: Record<string, unknown> = {}) => ({ name, url, score: 10, positions: [], ...extra });
type Posted = { seq: number; word: string; source: string };

// A line on `text` whose rank port opened and asked for its first word.
// The finder asks only once the engines and the tabs are in, so `before_rank` answers those first.
async function ranked_line(t: TestContext, tag: string, text: string, before_rank: (page: Awaited<ReturnType<typeof load_page>>) => Promise<void> = async () => {}, keymap: typeof KEYMAP | typeof INTO_LIST_KEYMAP = KEYMAP) {
  const page = await load_page(t, tag, { extra_commands: [OPEN_COMMAND, FINDER_COMMAND], keymap });
  const host = page.post_start(TICKET, text);
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await before_rank(page);
  await until(() => page.model_ports.some((port) => port.name === "desertfox_rank" && port.posted.length > 0));
  const rank_port = page.model_ports.find((port) => port.name === "desertfox_rank")!;
  const answer = (rows: unknown[], extra: Record<string, unknown> = {}) => {
    const request = rank_port.posted.at(-1) as Posted;
    rank_port.deliver({ type: "ranked", seq: request.seq, rows, partial: false, ...extra });
  };
  return { ...page, host, rank_port, answer };
}

test("Tab and the keys after it wait while the rows are on their way, then run in order on the rows that landed", async (t) => {
  const { input, rank_port, answer, press } = await ranked_line(t, "hold_tab", "open git");
  assert.deepEqual((rank_port.posted as Posted[]).map((request) => [request.source, request.word]), [["open", "git"]]);
  press("Tab");
  press("x");
  // Nothing ran yet: the line still holds the typed text.
  assert.equal(input.value, "open git");
  answer([ranked_row("GitHub", "https://github.com/"), ranked_row("Gitea", "https://gitea.test/")]);
  await until(() => input.value !== "open git");
  assert.equal(input.value, "open https://github.com/ x");
});

test("Tab waits for the newest word's rows, not for the rows of a word typed before it", async (t) => {
  const { input, rank_port, answer, press } = await ranked_line(t, "hold_newest", "open g");
  input.value = "open gi";
  input.selectionStart = input.selectionEnd = input.value.length;
  press("i");
  press("Tab");
  // The answer for `g` lands first: Tab still waits, and the page asks for `gi`.
  answer([ranked_row("Old", "https://old.test/")]);
  await until(() => rank_port.posted.length === 2);
  assert.equal(input.value, "open gi");
  answer([ranked_row("Gitea", "https://gitea.test/")]);
  await until(() => input.value !== "open gi");
  assert.equal(input.value, "open https://gitea.test/ ");
});

test("held keys run after 1 s when no rows land, so the line never stalls", async (t) => {
  const { input, press } = await ranked_line(t, "hold_timeout", "open git");
  press("Tab");
  press("x");
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(input.value, "open git");
  await until(() => input.value !== "open git");
  assert.equal(input.value, "open gitx");
});

test("behind a held key, browser shortcuts and Shift with an arrow act at once, and typed keys still wait in order", async (t) => {
  const { input, press, answer } = await ranked_line(t, "hold_native_key", "open git");
  // Keys typed before the host's `focused` lands wait for it, cancelled, whatever they are.
  await settle();
  assert.equal(press("Tab"), true);
  // Ctrl+V pastes and Shift+Left selects: the page must not cancel them, and Tab must not run early.
  assert.equal(press("v", { ctrlKey: true }), false);
  assert.equal(press("ArrowLeft", { shiftKey: true }), false);
  assert.equal(input.value, "open git");
  assert.equal(press("x"), true);
  answer([ranked_row("GitHub", "https://github.com/")]);
  await until(() => input.value !== "open git");
  assert.equal(input.value, "open https://github.com/ x");
});

test("behind a held key, a bound key that is not a row key runs at once, and a row key waits", async (t) => {
  const { input, press, answer } = await ranked_line(t, "hold_bound_keys", "open git");
  await settle();
  assert.equal(press("Tab"), true);
  // Ctrl+U clears the line now, before Tab, and Ctrl+N waits behind Tab for the rows.
  assert.equal(press("u", { ctrlKey: true }), true);
  assert.equal(input.value, "");
  assert.equal(press("n", { ctrlKey: true }), true);
  assert.equal(input.value, "");
});

test("the finder's Enter waits for the rows of the typed query and opens the first one that landed", async (t) => {
  const { answer, press_enter, host, rank_port } = await ranked_line(t, "hold_finder_enter", "anything rust", async ({ item_asks, model_ports }) => {
    await until(() => item_asks.length === 1 && model_ports.some((port) => port.name === "desertfox_tab_model"));
    item_asks[0]!([]);
    model_ports.find((port) => port.name === "desertfox_tab_model")!.deliver({ type: "snapshot", rev: 0, tabs: [], groups: [] });
  });
  press_enter();
  await settle();
  assert.deepEqual(host.submits(), []);
  assert.equal((rank_port.posted.at(-1) as Posted).source, "anything");
  const ref = "\u0001" + JSON.stringify({ kind: "page", url: "https://rust.test/" });
  answer([ranked_row("Rust", "https://rust.test/", { tag: "hist", ref })], { finder: { tab_boost: {}, tab_used: {}, sites: [] } });
  await until(() => host.submits().length === 1);
  const submitted = host.submits()[0] as { desertfox_cmdline: { invocation: { id: string; args: Record<string, string> } } };
  assert.equal(submitted.desertfox_cmdline.invocation.id, "open.anything");
  assert.equal(submitted.desertfox_cmdline.invocation.args.query, ref);
});

test("Enter on a ranked list that is not the finder runs the text at once", async (t) => {
  const { press_enter, host } = await ranked_line(t, "no_hold_open_enter", "open https://example.test/");
  press_enter();
  await until(() => host.submits().length === 1);
  assert.equal(host.submits().length, 1);
});

test("the rank port closes with the line, and a port the background closes leaves an empty list", async (t) => {
  const closing = await ranked_line(t, "rank_port_closes", "open git");
  closing.press("Escape");
  closing.press("Escape");
  await settle();
  assert.equal(closing.rank_port.disconnected, true);
  const dropped = await ranked_line(t, "rank_port_dropped", "open git");
  dropped.rank_port.drop();
  await until(() => dropped.note.textContent === "no match");
  assert.equal(dropped.note.textContent, "no match");
});

test("Tab starts list mode on tab rows: the cue shows, letters act or do nothing and never type, and i types again", async (t) => {
  const key = (id: string, args?: Record<string, unknown>) => ({ kind: "leaf", steps: [{ invocation: { id, ...(args && { args }) }, runs_in: "content", count_rule: "ignore" }] });
  const list_tab = { kind: "branch", children: { j: key("list.move", { to: "next" }), x: key("tab.act", { action: "close", force: false }), i: key("list.leave", { to: "type" }), "<Escape>": key("mode.escape") } };
  const cmdline = (KEYMAP.modes.cmdline as { children: Record<string, unknown> }).children;
  const keymap = { ...KEYMAP, modes: { ...KEYMAP.modes, cmdline: { kind: "branch", children: { ...cmdline, "<Tab>": key("cmdline.next_completion", { into_list: true }) } }, list_tab: { kind: "branch", children: { x: list_tab.children.x } } } };
  const { body_classes, list, note, prompt, input, sent, model_ports, post_start, press } = await load_page(t, "list_mode", { with_tab_command: true, keymap, list_modes: { list_tab } });
  const host = post_start(TICKET, "tab ");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await until(() => model_ports.length === 1);
  press("a");
  model_ports[0]!.deliver({ type: "snapshot", rev: 0, tabs: [ROW, { ...ROW, id: 2, index: 1, title: "Alpine" }], groups: [] });
  await until(() => list.children.length === 2);
  press("Tab");
  await settle();
  assert.equal(body_classes.has("desertfox-cmdline-list"), true);
  assert.equal(prompt.textContent, "tab: ");
  assert.equal(note.textContent, "list: tab  i type");
  const typed = input.value;
  assert.equal(press("q"), true, "a letter no key binds is cancelled");
  assert.equal(input.value, typed);
  assert.equal(press("j"), true);
  assert.equal(press("a", { ctrlKey: true }), false, "a chord is left to the browser");
  assert.equal(press("i"), true);
  assert.equal(body_classes.has("desertfox-cmdline-list"), false);
  assert.equal(prompt.textContent, ">> ");
  assert.equal(press("q"), false, "typing again: the browser types the letter");
  assert.equal(sent.some((message) => message.type === "run"), false);
});

// What a tab verb in the line sends: `tab.act` through the router, with the ids the key press fixed, and neither `.` nor a macro may keep it.
const RUN_CLOSE = { type: "run", invocations: [{ id: "tab.act", args: { action: "close", force: false, tabs: "1" } }], mode: "normal", from_line: true, skip_repeat: true };

test("a tab verb in list mode sends one run message that skips repeat, and the line stays open in list mode", async (t) => {
  const { press, sent, body_classes } = await keys_line(t, "verb_run", { run_answer: async () => ({ ok: true }) });
  assert.equal(press("x"), true);
  await until(() => sent.some((message) => message.type === "run"));
  assert.deepEqual(sent.filter((message) => message.type === "run"), [RUN_CLOSE]);
  assert.equal(body_classes.has("desertfox-cmdline-list"), true);
  assert.equal(sent.some((message) => message.type === "tab_rows_action"), false);
});

test("a refusal of the run shows as the line's note, and an ok answer leaves the note alone", async (t) => {
  const refusing = await keys_line(t, "verb_refused", { run_answer: async () => ({ ok: false, refusal: { id: "tab.act", message: "Refused to close 11 tabs" } }) });
  refusing.press("x");
  await until(() => refusing.note.textContent === "Refused to close 11 tabs");
  assert.equal(refusing.note.textContent, "Refused to close 11 tabs");
  const ok = await keys_line(t, "verb_ok", { run_answer: async () => ({ ok: true }) });
  const before = ok.note.textContent;
  ok.press("x");
  await until(() => ok.sent.some((message) => message.type === "run"));
  await settle();
  assert.equal(ok.note.textContent, before);
});

test("an answer that arrives after the line ended is dropped", async (t) => {
  let answer: (value: unknown) => void = () => {};
  const { press, sent, note, to_parent } = await keys_line(t, "verb_late", { run_answer: () => new Promise((resolve) => void (answer = resolve)) });
  press("x");
  await until(() => sent.some((message) => message.type === "run"));
  press("q");
  await until(() => to_parent.some((message) => JSON.stringify(message).includes("close")));
  const before = note.textContent;
  answer({ ok: false, refusal: { id: "tab.act", message: "too late" } });
  await settle();
  assert.equal(note.textContent, before);
});

// A drop of row 1 beside row 2 over the page. `answer` plays the background's answer to each run, by its action. The patch that follows swaps the two rows, as the real move does.
async function drop_line(t: TestContext, tag: string, answer: (action: string) => unknown) {
  const move_key = { kind: "leaf", steps: [{ invocation: { id: "tab.act", args: { action: "move" } }, runs_in: "content", count_rule: "ignore" }] };
  const page = await keys_line(t, tag, { run_answer: async (message) => answer((message as { invocations: { args: { action: string } }[] }).invocations[0]!.args.action), extra_keys: { M: move_key } });
  page.press(" ");
  assert.match(page.input.value, /Alpine/, "the mark moved the highlight down to row 2");
  const runs = () => page.sent.filter((message) => message.type === "run").length;
  const swap = () => page.model_ports[0]!.deliver({ type: "patch", rev: 1, upserts: [{ ...ROW, id: 1, index: 1 }, { ...ROW, id: 2, index: 0, title: "Alpine" }], removed: [] });
  return { ...page, runs, swap };
}

const OK = { ok: true };
const REFUSED = { ok: false, refusal: { id: "tab.act", message: "refused" } };

test("a drop that the background accepts lands the highlight on the first moved tab when the patch comes", async (t) => {
  const { press, runs, swap, input } = await drop_line(t, "drop_ok", () => OK);
  press("M");
  await until(() => runs() === 1);
  swap();
  await until(() => /Alpha/.test(input.value));
  assert.match(input.value, /Alpha/);
});

test("a refused drop ends the wait, so the reorder that follows leaves the highlight", async (t) => {
  const { press, runs, swap, input } = await drop_line(t, "drop_refused", () => REFUSED);
  press("M");
  await until(() => runs() === 1);
  await settle();
  swap();
  await settle();
  assert.match(input.value, /Alpine/);
});

test("an accepted drop that changes nothing ends the wait after the patch wait, so a later reorder leaves the highlight", async (t) => {
  const { press, runs, swap, input } = await drop_line(t, "drop_timer", () => OK);
  press("M");
  await until(() => runs() === 1);
  await new Promise((resolve) => setTimeout(resolve, 2200));
  swap();
  await settle();
  assert.match(input.value, /Alpine/);
});

test("a refused verb of another action does not end the wait of a drop", async (t) => {
  const { press, runs, swap, input } = await drop_line(t, "drop_other_refused", (action) => (action === "move" ? OK : REFUSED));
  press("M");
  await until(() => runs() === 1);
  press("x");
  await until(() => runs() === 2);
  await settle();
  swap();
  await until(() => /Alpha/.test(input.value));
  assert.match(input.value, /Alpha/);
});

// A line in list mode over two tab rows, with `?` bound and `g` a prefix of `gg`. `keys_key` is the key bound to `list.keys`.
async function keys_line(t: TestContext, tag: string, { keys_key = "?", delay_ms, extra_keys = {}, extra_g = {}, ...setup }: PageSetup & { keys_key?: string | null; delay_ms?: number; extra_keys?: Record<string, unknown>; extra_g?: Record<string, unknown> } = {}) {
  const key = (id: string, args?: Record<string, unknown>) => ({ kind: "leaf", steps: [{ invocation: { id, ...(args && { args }) }, runs_in: "content", count_rule: "ignore" }] });
  const list_tab = {
    kind: "branch",
    children: {
      j: key("list.move", { to: "next" }),
      x: key("tab.act", { action: "close", force: false }),
      i: key("list.leave", { to: "type" }),
      q: key("list.leave", { to: "close" }),
      "<Space>": key("list.select", { action: "toggle" }),
      "<Escape>": key("mode.escape"),
      g: { kind: "branch", children: { g: key("list.move", { to: "first" }), ...extra_g } },
      ...(keys_key === null ? {} : { [keys_key]: key("list.keys") }),
      ...extra_keys,
    },
  };
  const cmdline = (KEYMAP.modes.cmdline as { children: Record<string, unknown> }).children;
  const keymap = { ...KEYMAP, ...(delay_ms !== undefined && { which_key_delay_ms: delay_ms }), modes: { ...KEYMAP.modes, cmdline: { kind: "branch", children: { ...cmdline, "<Tab>": key("cmdline.next_completion", { into_list: true }) } }, list_tab } };
  const page = await load_page(t, tag, { with_tab_command: true, keymap, list_modes: { list_tab, list: { kind: "branch", children: { j: list_tab.children.j } } }, ...setup });
  const host = page.post_start(TICKET, "tab ");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await until(() => page.model_ports.length === 1);
  page.press("a");
  page.model_ports[0]!.deliver({ type: "snapshot", rev: 0, tabs: [ROW, { ...ROW, id: 2, index: 1, title: "Alpine" }], groups: [] });
  await until(() => page.list.children.length === 2);
  page.press("Tab");
  await until(() => page.body_classes.has("desertfox-cmdline-list"));
  assert.equal(page.body_classes.has("desertfox-cmdline-list"), true);
  // Counts how often the rows are drawn again.
  const counted = { redraws: 0 };
  const draw = page.list.replaceChildren;
  page.list.replaceChildren = (...nodes: unknown[]) => (counted.redraws++, draw(...nodes));
  const selected_rows = () => (page.list.children as { className: string }[]).filter((row) => row.className.includes("desertfox-cmdline-item-selected")).length;
  return { ...page, host, counted, selected_rows };
}

test("? loads the keys chunk once and shows the panel, and the tab rows are not drawn again", async (t) => {
  const { press, list, input, script_tags, keys_log, keys_is_open, counted } = await keys_line(t, "keys_open");
  const rows_before = [...list.children];
  const focus_before = input.focus_count;
  assert.equal(press("?"), true);
  await until(() => keys_is_open());
  assert.deepEqual([script_tags, keys_log], [["cmdline_keys.js"], ["all"]]);
  assert.equal(counted.redraws, 0);
  assert.deepEqual(list.children, rows_before);
  assert.equal(input.focus_count, focus_before, "the panel never takes the focus");
  press("?");
  assert.deepEqual([keys_log, keys_is_open()], [["all", "prefix:-", "close"], false]);
  assert.equal(counted.redraws, 0, "closing it draws no row either");
  press("?");
  await until(() => keys_is_open());
  assert.deepEqual([script_tags.length, keys_log.at(-1)], [1, "all"]);
});

test("Escape closes the open panel and nothing else: the selection stays, and the next Escape clears it", async (t) => {
  const { press, keys_log, keys_is_open, selected_rows, body_classes } = await keys_line(t, "keys_escape");
  press("<Space>".replace("<Space>", " "));
  assert.equal(selected_rows(), 1);
  press("?");
  await until(() => keys_is_open());
  assert.equal(press("Escape"), true);
  assert.deepEqual([keys_log, keys_is_open(), selected_rows(), body_classes.has("desertfox-cmdline-list")], [["all", "close"], false, 1, true]);
  press("Escape");
  assert.deepEqual([selected_rows(), body_classes.has("desertfox-cmdline-list")], [0, true]);
  press("Escape");
  assert.equal(body_classes.has("desertfox-cmdline-list"), false);
});

test("other list keys act while the panel shows and leave it open", async (t) => {
  const { press, keys_log, keys_is_open, selected_rows } = await keys_line(t, "keys_other_keys");
  press("?");
  await until(() => keys_is_open());
  press(" ");
  assert.deepEqual([selected_rows(), keys_is_open(), keys_log], [1, true, ["all", "prefix:-"]]);
});

test("a held prefix loads the chunk and shows its panel, and the key that completes it hides the panel", async (t) => {
  const { press, script_tags, keys_log, keys_is_open } = await keys_line(t, "keys_prefix", { delay_ms: 300 });
  assert.equal(press("g"), true);
  await until(() => keys_is_open());
  assert.deepEqual([script_tags, keys_log], [["cmdline_keys.js"], ["prefix:g"]]);
  press("g");
  assert.deepEqual([keys_log, keys_is_open()], [["prefix:g", "prefix:-"], false]);
});

test("with the delay off a held prefix loads no chunk", async (t) => {
  const { press, script_tags, keys_log } = await keys_line(t, "keys_prefix_off", { delay_ms: 0 });
  press("g");
  press("g");
  await settle();
  assert.deepEqual([script_tags, keys_log], [[], []]);
});

test("Escape on a prefix whose panel is up ends the prefix and clears the selection, as with no panel", async (t) => {
  const { press, keys_log, keys_is_open, selected_rows } = await keys_line(t, "keys_prefix_escape", { delay_ms: 300 });
  press(" ");
  press("g");
  await until(() => keys_is_open());
  press("Escape");
  assert.deepEqual([selected_rows(), keys_log.at(-1)], [0, "prefix:-"]);
  press("g");
  assert.equal(keys_log.at(-1), "prefix:g", "a lone g after Escape is a first key again");
});

test("Escape on a prefix that shows no panel yet ends it as today: the selection clears", async (t) => {
  const { press, keys_log, selected_rows } = await keys_line(t, "keys_prefix_escape_early", { delay_ms: 300, keys_opens_on_prefix: false });
  press(" ");
  press("g");
  await until(() => keys_log.length > 0);
  press("Escape");
  assert.equal(selected_rows(), 0);
  assert.equal(keys_log.at(-1), "prefix:-");
});

test("Backspace with a panel up only dismisses it, and with none up it acts as before", async (t) => {
  const { press, keys_log, keys_is_open, selected_rows } = await keys_line(t, "keys_backspace", { delay_ms: 300 });
  press(" ");
  press("?");
  await until(() => keys_is_open());
  assert.equal(press("Backspace"), true);
  assert.deepEqual([keys_is_open(), keys_log.at(-1), selected_rows()], [false, "close", 1]);
  press("g");
  await until(() => keys_is_open());
  assert.equal(press("Backspace"), true, "a prefix panel too");
  assert.deepEqual([keys_is_open(), keys_log.at(-1)], [false, "close"]);
  assert.equal(press("Backspace"), false, "with no panel the key is left to the browser");
});

test("the panel hides when the line leaves list mode or closes", async (t) => {
  const left = await keys_line(t, "keys_leave");
  left.press("?");
  await until(() => left.keys_is_open());
  left.press("i");
  assert.equal(left.keys_is_open(), false);
  const closed = await keys_line(t, "keys_close");
  closed.press("?");
  await until(() => closed.keys_is_open());
  closed.press("q");
  assert.equal(closed.keys_is_open(), false);
});

test("a chunk that fails to load says so, and the line keeps working", async (t) => {
  const { press, note, keys_is_open } = await keys_line(t, "keys_chunk_fails", { keys_chunk: "fails" });
  press("?");
  await until(() => note.textContent === "keys unavailable");
  assert.equal(note.textContent, "keys unavailable");
  assert.equal(keys_is_open(), false);
  assert.equal(press("j"), true);
});

test("a later load that works clears the failure note without redrawing the rows", async (t) => {
  const { press, note, keys_is_open, list } = await keys_line(t, "keys_chunk_recovers", { keys_chunk: "fails_once" });
  press("?");
  await until(() => note.textContent === "keys unavailable");
  const rows = [...list.children];
  press("?");
  await until(() => keys_is_open());
  assert.notEqual(note.textContent, "keys unavailable");
  assert.deepEqual([...list.children], rows, "the rows are the same elements");
});

test("the note names the bound key, and a remapped key opens and closes the panel", async (t) => {
  const { press, note, keys_is_open } = await keys_line(t, "keys_remapped", { keys_key: "K" });
  assert.equal(note.textContent, "list: tab  K keys  i type");
  press("K");
  await until(() => keys_is_open());
  assert.equal(press("?"), true, "an unbound key does nothing");
  assert.equal(keys_is_open(), true);
  press("K");
  assert.equal(keys_is_open(), false);
});

test("any alias of the keys command closes the panel", async (t) => {
  const { press, keys_is_open } = await keys_line(t, "keys_alias", { extra_keys: { K: { kind: "leaf", steps: [{ invocation: { id: "list.keys" }, runs_in: "content", count_rule: "ignore" }] } } });
  press("?");
  await until(() => keys_is_open());
  press("K");
  assert.equal(keys_is_open(), false);
  press("K");
  await until(() => keys_is_open());
  press("?");
  assert.equal(keys_is_open(), false);
});

test("a keys binding of two keys is in the note and toggles the panel", async (t) => {
  const { press, note, keys_is_open } = await keys_line(t, "keys_sequence", { keys_key: null, extra_g: { "?": { kind: "leaf", steps: [{ invocation: { id: "list.keys" }, runs_in: "content", count_rule: "ignore" }] } } });
  assert.equal(note.textContent, "list: tab  g? keys  i type");
  press("g");
  press("?");
  await until(() => keys_is_open());
  press("g");
  press("?");
  assert.equal(keys_is_open(), false);
});

test("the note says nothing of keys when none is bound", async (t) => {
  const { note } = await keys_line(t, "keys_unbound", { keys_key: null });
  assert.equal(note.textContent, "list: tab  i type");
});

test("the keys panel sits above the list in the page and takes no pointer", () => {
  const html = readFileSync(new URL("../../src/cmdline/cmdline.html", import.meta.url), "utf8");
  assert.ok(html.indexOf('id="keys"') > 0 && html.indexOf('id="keys"') < html.indexOf('id="list"'));
  assert.match(CMDLINE_STYLE, /#keys \{[^}]*pointer-events: none/);
});

test("v, Ctrl+A and Ctrl+R in list mode reach list.select, are cancelled and mark rows", async (t) => {
  const select = (action: string) => ({ kind: "leaf", steps: [{ invocation: { id: "list.select", args: { action } }, runs_in: "content", count_rule: "ignore" }] });
  const { press, selected_rows, input } = await keys_line(t, "range_keys", { extra_keys: { v: select("range"), "<C-a>": select("all"), "<C-r>": select("invert") } });
  const typed = input.value;
  assert.equal(press("v"), true);
  assert.equal(selected_rows(), 1);
  assert.equal(press("v"), true);
  assert.equal(press("a", { ctrlKey: true }), true, "Ctrl+A is cancelled");
  assert.equal(selected_rows(), 2);
  assert.equal(press("r", { ctrlKey: true }), true, "Ctrl+R is cancelled, so the page does not reload");
  assert.equal(selected_rows(), 0);
  assert.equal(input.value, typed);
});

const kinds = (received: unknown[]) => received.map((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind);

test("with no stored place the line stays at the bottom, as it always did, and tells the host no place", async (t) => {
  const { body_data, post_start } = await load_page(t, "place_none");
  const host = post_start(TICKET, "j");
  await host.opened();
  assert.equal(body_data.placement, "bottom");
  assert.deepEqual(kinds(host.received).filter((kind) => kind === "placement"), []);
});

test("cmdline_position wins over the style, the place goes to the host before the first resize, and the line shows once the host says placed", async (t) => {
  const { body_data, post_start } = await load_page(t, "place_top", { theme: { ui_style: { name: "neovim", panels: "" }, cmdline_position: "top" } });
  const host = post_start(TICKET, "j");
  await host.opened();
  assert.equal(body_data.placement, "top");
  // First of all, so it comes before any `resize` and `opened`.
  assert.deepEqual(host.received[0], { desertfox_cmdline: { kind: "placement", placement: "top" } });
  assert.equal(body_data.placed, undefined);
  host.port.postMessage({ desertfox_cmdline: { kind: "placed" } });
  await until(() => body_data.placed !== undefined);
  assert.equal(body_data.placed, "");
});

test("the style's default place applies under `style`, and a style with none, or an unknown value, reads as the bottom", async (t) => {
  STYLE_PLACEMENTS.neovim = "center";
  t.after(() => void delete STYLE_PLACEMENTS.neovim);
  const styled = await load_page(t, "place_style", { theme: { ui_style: { name: "neovim", panels: "" } } });
  const host = styled.post_start(TICKET, "j");
  await host.opened();
  assert.equal(styled.body_data.placement, "center");
  assert.deepEqual(host.received[0], { desertfox_cmdline: { kind: "placement", placement: "center" } });
  const unknown = await load_page(t, "place_unknown", { theme: { ui_style: { name: "reticle", panels: "" }, cmdline_position: "left:0" } });
  await unknown.post_start(TICKET, "j").opened();
  assert.equal(unknown.body_data.placement, "bottom");
});

test("a change of the stored place while the line is open leaves it where it opened", async (t) => {
  const { body_data, post_start, storage_listeners } = await load_page(t, "place_live", { theme: { ui_style: { name: "reticle", panels: "" }, cmdline_position: "center" } });
  const host = post_start(TICKET, "j");
  await host.opened();
  storage_listeners.forEach((listener) => listener({ [THEME_STORAGE_KEY]: { newValue: { ui_style: { name: "neovim", panels: "" }, cmdline_position: "top" } } }, "local"));
  await settle();
  assert.equal(body_data.placement, "center");
  assert.deepEqual(kinds(host.received).filter((kind) => kind === "placement"), ["placement"]);
});

test("a search line opens at the bottom whatever the place, and the next line goes back to the place", async (t) => {
  const theme = { ui_style: { name: "reticle", panels: "" }, cmdline_position: "center" };
  const searched = await load_page(t, "place_search", { theme });
  const search = searched.post_start(TICKET, "", [], { search: "forward" });
  await search.opened();
  assert.equal(searched.body_data.placement, "bottom");
  assert.deepEqual(kinds(search.received).filter((kind) => kind === "placement"), []);
  const command = await load_page(t, "place_after_search", { theme });
  const line = command.post_start(TICKET, "j");
  await line.opened();
  assert.equal(command.body_data.placement, "center");
  assert.deepEqual(line.received[0], { desertfox_cmdline: { kind: "placement", placement: "center" } });
});

// List mode on mark and quickmark rows over the page. The rows come from `complete_items` asks the test answers, and `x` sends one `run` message for each row.
const DELETE_COMMANDS = [
  { id: "mark.delete", label: "Delete mark", intent: "", params: [{ name: "mark", type: "string", rest: true, main: true, values: { from: "marks" } }] },
  { id: "quickmark.delete", label: "Delete quickmark", intent: "", params: [{ name: "quickmark", type: "string", rest: true, main: true, values: { from: "saved_quickmarks" } }] },
  { id: "session.delete", label: "Delete session", intent: "", params: [{ name: "name", type: "string", rest: true, main: true, values: { from: "sessions" } }] },
  { id: "session.rename", label: "Rename session", intent: "", params: [{ name: "name", type: "string", rest: true, main: true, values: { from: "sessions" } }, { name: "to", type: "string" }] },
  { id: "workspace.close", label: "Close workspace", intent: "", params: [{ name: "name", type: "string", rest: true, main: true, optional: true, values: { from: "here_workspaces" } }] },
  { id: "workspace.rename", label: "Rename workspace", intent: "", params: [{ name: "name", type: "string", rest: true, main: true }, { name: "workspace", type: "string", optional: true }] },
  { id: "workspace.number", label: "Number workspace", intent: "", params: [{ name: "number", type: "int", min: 1, max: 99 }, { name: "workspace", type: "string", optional: true }] },
  { id: "bookmark.remove", label: "Remove bookmark", intent: "", params: [{ name: "bookmark", type: "string", rest: true, main: true, optional: true, values: { from: "bookmarks" } }, { name: "id", type: "string", optional: true }] },
  { id: "bookmark.rename", label: "Rename bookmark", intent: "", params: [{ name: "title", type: "string", rest: true, main: true }, { name: "bookmark", type: "string", optional: true, values: { from: "bookmarks" } }, { name: "id", type: "string", optional: true }] },
  { id: "bookmark.edit_url", label: "Edit bookmark address", intent: "", params: [{ name: "url", type: "string", main: true }, { name: "bookmark", type: "string", optional: true, values: { from: "bookmarks" } }, { name: "id", type: "string", optional: true }] },
  { id: "bookmark.move", label: "Move bookmark", intent: "", params: [{ name: "folder", type: "string", rest: true, main: true, values: { from: "folders" } }, { name: "bookmark", type: "string", optional: true, values: { from: "bookmarks" } }, { name: "id", type: "string", optional: true }] },
  { id: "quickmark.list", name: "quickmarks", label: "List quickmarks", intent: "", params: [{ name: "quickmark", type: "string", rest: true, main: true, values: { from: "quickmarks" } }] },
];

async function marks_line(t: TestContext, tag: string, text: string, run_answer: (message: unknown) => Promise<unknown>, setup: PageSetup = {}) {
  const key = (id: string, args?: Record<string, unknown>) => ({ kind: "leaf", steps: [{ invocation: { id, ...(args && { args }) }, runs_in: "content", count_rule: "ignore" }] });
  const verbs = (id: string, extra: Record<string, unknown> = {}) => ({ kind: "branch", children: { ...extra, x: key(id), q: key("list.leave", { to: "close" }), "<Space>": key("list.select", { action: "toggle" }), "<C-a>": key("list.select", { action: "all" }) } });
  const cmdline = (KEYMAP.modes.cmdline as { children: Record<string, unknown> }).children;
  const list_modes = { list_mark: verbs("mark.delete"), list_quickmark: verbs("quickmark.delete"), list_session: verbs("session.delete", { r: { kind: "leaf", steps: [{ invocation: { id: "session.rename", prompt: { param: "to" } }, runs_in: "content", count_rule: "ignore" }] } }), list_workspace: verbs("workspace.close", { r: { kind: "leaf", steps: [{ invocation: { id: "workspace.rename", prompt: { param: "name" } }, runs_in: "content", count_rule: "ignore" }] }, n: { kind: "leaf", steps: [{ invocation: { id: "workspace.number", prompt: { param: "number" } }, runs_in: "content", count_rule: "ignore" }] } }), list_bookmark: verbs("bookmark.remove", { r: { kind: "leaf", steps: [{ invocation: { id: "bookmark.rename", prompt: { param: "title" } }, runs_in: "content", count_rule: "ignore" }] }, e: { kind: "leaf", steps: [{ invocation: { id: "bookmark.edit_url", prompt: { param: "url" } }, runs_in: "content", count_rule: "ignore" }] }, M: { kind: "leaf", steps: [{ invocation: { id: "bookmark.move", prompt: { param: "folder" } }, runs_in: "content", count_rule: "ignore" }] } }) };
  const keymap = { ...KEYMAP, modes: { ...KEYMAP.modes, cmdline: { kind: "branch", children: { ...cmdline, "<Tab>": key("cmdline.next_completion", { into_list: true }) } }, ...list_modes } };
  const page = await load_page(t, tag, { extra_commands: DELETE_COMMANDS, keymap, list_modes, run_answer, ...setup });
  const host = page.post_start(TICKET, text);
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  const answered = new Set<number>();
  const asks = () => page.sent.filter((message) => message.type === "complete_items").map((message) => message.kind as string);
  // Answers the oldest ask of this kind that nobody answered yet.
  const answer = async (kind: string, names: string[]) => {
    await until(() => asks().some((asked, index) => asked === kind && !answered.has(index)));
    const index = asks().findIndex((asked, at) => asked === kind && !answered.has(at));
    answered.add(index);
    page.item_asks[index]!(names.map((name) => ({ name, description: `${name} row` })));
    await settle();
  };
  const runs = () => page.sent.filter((message) => message.type === "run").map((message) => (message as unknown as { invocations: { id: string; args: Record<string, string> }[] }).invocations);
  return { ...page, asks, answer, runs };
}

test("x on marked marks sends one run for each row, in order, and reads the marks again when the last one answers", async (t) => {
  const answers = [{ ok: true }, { ok: true }];
  const line = await marks_line(t, "marks_two_runs", "mark.delete ", async () => answers.shift());
  await line.answer("marks", ["a", "b", "c"]);
  line.press("Tab");
  await until(() => line.prompt.textContent === "mark: ");
  line.press(" ");
  line.press(" ");
  line.press("x");
  await until(() => line.runs().length === 2);
  assert.deepEqual(line.runs(), [[{ id: "mark.delete", args: { mark: "a" } }], [{ id: "mark.delete", args: { mark: "b" } }]]);
  await until(() => line.asks().filter((kind) => kind === "marks").length === 2);
  assert.deepEqual(line.asks(), ["marks", "marks"], "the marks are asked for again once, and no other source");
});

test("x on marked sessions sends one run for each row, and r renames the highlighted session only, through the value picker", async (t) => {
  const line = await marks_line(t, "sessions_runs", "session.delete ", async () => ({ ok: true }));
  await line.answer("sessions", ["kt work", "-odd @", "play"]);
  line.press("Tab");
  await until(() => line.prompt.textContent === "session: ");
  line.press(" ");
  line.press(" ");
  line.press("x");
  await until(() => line.runs().length === 2);
  assert.deepEqual(line.runs(), [[{ id: "session.delete", args: { name: "kt work" } }], [{ id: "session.delete", args: { name: "-odd @" } }]]);
  await until(() => line.asks().filter((kind) => kind === "sessions").length === 2);
  assert.deepEqual(line.asks(), ["sessions", "sessions"], "the sessions are asked for again once, and no other source");
  await line.answer("sessions", ["play"]);
  line.press("r");
  await until(() => line.prompt.textContent === "to: ");
  assert.equal(line.prompt.textContent, "to: ");
});

test("x on marked workspaces sends one run for each row, and r and n open the value picker on the highlighted row", async (t) => {
  const line = await marks_line(t, "workspaces_runs", "workspace.close ", async () => ({ ok: true }));
  await line.answer("here_workspaces", ["mail", "docs", "play"]);
  line.press("Tab");
  await until(() => line.prompt.textContent === "workspace: ");
  assert.equal(line.prompt.textContent, "workspace: ");
  line.press(" ");
  line.press(" ");
  line.press("x");
  await until(() => line.runs().length === 2);
  assert.deepEqual(line.runs(), [[{ id: "workspace.close", args: { name: "mail" } }], [{ id: "workspace.close", args: { name: "docs" } }]]);
  await line.answer("here_workspaces", ["play"]);
  line.press("r");
  await until(() => line.prompt.textContent === "name: ");
  assert.equal(line.prompt.textContent, "name: ");
  line.press("Escape");
  await until(() => line.prompt.textContent === "workspace: ");
  assert.equal(line.prompt.textContent, "workspace: ");
  line.press("n");
  await until(() => line.prompt.textContent === "number: ");
  assert.equal(line.prompt.textContent, "number: ");
});

test("x on marked bookmarks sends one run for each guid, r and M open their pickers, and e opens the picker with the row's address", async (t) => {
  const line = await marks_line(t, "bookmarks_runs", "bookmark.remove ", async () => ({ ok: true }));
  await until(() => line.asks().includes("bookmarks"));
  const rows = ["one", "two", "three"].map((name, index) => ({ title: name, url: `https://${name}.test/`, folders: [0], id: `guid0000000${index}` }));
  line.item_asks[line.asks().indexOf("bookmarks")]!({ rows, folders: ["Toolbar"] } as never);
  await settle();
  line.press("Tab");
  await until(() => line.prompt.textContent === "bookmark: ");
  line.press(" ");
  line.press(" ");
  line.press("x");
  await until(() => line.runs().length === 2);
  assert.deepEqual(line.runs(), [[{ id: "bookmark.remove", args: { id: "guid00000000" } }], [{ id: "bookmark.remove", args: { id: "guid00000001" } }]]);
  // The page reads the bookmarks again after the runs, and the keys wait for that read.
  await until(() => line.asks().filter((kind) => kind === "bookmarks").length === 2);
  line.item_asks[1]!({ rows: rows.slice(2), folders: ["Toolbar"] } as never);
  await settle();
  line.press("r");
  await until(() => line.prompt.textContent === "title: ");
  assert.equal(line.prompt.textContent, "title: ");
  line.press("Escape");
  await until(() => line.prompt.textContent === "bookmark: ");
  line.press("e");
  await until(() => line.prompt.textContent === "url: ");
  assert.equal(line.prompt.textContent, "url: ");
  assert.equal(line.input.value, "https://three.test/");
  line.press("Escape");
  await until(() => line.prompt.textContent === "bookmark: ");
  line.press("M");
  await until(() => line.prompt.textContent === "folder: ");
  assert.equal(line.prompt.textContent, "folder: ");
});

test("x on marked history rows sends one run for each address, and the stale push after the removals takes the rows out", async (t) => {
  const key = (id: string, args?: Record<string, unknown>, prompt?: Record<string, unknown>) => ({ kind: "leaf", steps: [{ invocation: { id, ...(args && { args }), ...(prompt && { prompt }) }, runs_in: "content", count_rule: "ignore" }] });
  const list_modes = { list_history: { kind: "branch", children: { x: key("history.delete", undefined, { param: "url" }), "<Space>": key("list.select", { action: "toggle" }) } } };
  const commands = [
    { id: "history.open", name: "history", label: "Open history entry", intent: "", params: [{ name: "entry", type: "string", rest: true, main: true, values: { from: "history" } }] },
    { id: "history.delete", label: "Delete history entry", intent: "", params: [{ name: "url", type: "string", rest: true, main: true, format: "url", values: { from: "history" } }] },
  ];
  const page = await load_page(t, "history_runs", { extra_commands: commands, keymap: { ...INTO_LIST_KEYMAP, modes: { ...INTO_LIST_KEYMAP.modes, ...list_modes } }, list_modes, run_answer: async () => ({ ok: true }) });
  const host = page.post_start(TICKET, "history ");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await until(() => page.model_ports.some((port) => port.name === "desertfox_rank" && port.posted.length > 0));
  const rank_port = page.model_ports.find((port) => port.name === "desertfox_rank")!;
  const answer = (rows: unknown[]) => rank_port.deliver({ type: "ranked", seq: (rank_port.posted.at(-1) as Posted).seq, rows, partial: false });
  const rows = ["one", "two", "three"].map((name) => ranked_row(name, `https://${name}.test/`));
  answer(rows);
  await settle();
  page.press("Tab");
  await until(() => page.prompt.textContent === "history: ");
  assert.equal(page.prompt.textContent, "history: ");
  page.press(" ");
  page.press(" ");
  page.press("x");
  const runs = () => page.sent.filter((message) => message.type === "run").map((message) => (message as unknown as { invocations: unknown[] }).invocations);
  await until(() => runs().length === 2);
  assert.deepEqual(runs(), [[{ id: "history.delete", args: { url: "https://one.test/" } }], [{ id: "history.delete", args: { url: "https://two.test/" } }]]);
  // The Worker pushes stale once the removals apply, and the page asks again.
  const asked = rank_port.posted.length;
  rank_port.deliver({ type: "stale" });
  await until(() => rank_port.posted.length > asked);
  assert.ok(rank_port.posted.length > asked, "the stale push makes the page ask again");
  answer(rows.slice(2));
  await until(() => page.list.children.length === 1);
  assert.equal(page.list.children.length, 1);
  assert.equal(page.input.value, "history https://three.test/ ");
});

test("x on marked group rows sends one close for each group id, and a mark of a group that closed elsewhere is dropped", async (t) => {
  const key = (id: string, prompt: Record<string, unknown>) => ({ kind: "leaf", steps: [{ invocation: { id, prompt }, runs_in: "content", count_rule: "ignore" }] });
  const list_modes = { list_group: { kind: "branch", children: { x: key("tabgroup.close", { param: "id" }), "<Space>": { kind: "leaf", steps: [{ invocation: { id: "list.select", args: { action: "toggle" } }, runs_in: "content", count_rule: "ignore" }] } } } };
  const commands = [{ id: "tabgroup.close", label: "Close tab group", intent: "", params: [{ name: "group", type: "string", rest: true, main: true, optional: true, values: { from: "groups" } }, { name: "id", type: "string", optional: true }] }];
  const page = await load_page(t, "group_runs", { extra_commands: commands, keymap: { ...INTO_LIST_KEYMAP, modes: { ...INTO_LIST_KEYMAP.modes, ...list_modes } }, list_modes, run_answer: async () => ({ ok: true }) });
  const host = page.post_start(TICKET, "tabgroup.close ");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await until(() => page.model_ports.some((port) => port.name === "desertfox_tab_model"));
  const model = page.model_ports.find((port) => port.name === "desertfox_tab_model")!;
  const group = (id: number, title: string) => ({ id, window_id: 10, title, color: "blue", collapsed: false });
  model.deliver({ type: "snapshot", rev: 0, tabs: [1, 2, 3].map((id) => ({ ...ROW, id, index: id, group_id: id })), groups: [group(1, "One"), group(2, "Two"), group(3, "Three")] });
  await until(() => page.list.children.length === 3);
  page.press("Tab");
  await until(() => page.prompt.textContent === "group: ");
  assert.equal(page.prompt.textContent, "group: ");
  for (const _ of [1, 2, 3]) page.press(" ");
  // Group 2 closes in another window or from the strip before x: its mark goes, the other two stay.
  model.deliver({ type: "patch", rev: 1, upserts: [], removed: [2], groups_removed: [2] });
  await until(() => page.list.children.length === 2);
  assert.equal(page.list.children.length, 2);
  page.press("x");
  const runs = () => page.sent.filter((message) => message.type === "run").map((message) => (message as unknown as { invocations: unknown[] }).invocations);
  await until(() => runs().length === 2);
  assert.deepEqual(runs(), [[{ id: "tabgroup.close", args: { id: "1" } }], [{ id: "tabgroup.close", args: { id: "3" } }]]);
});

test("x on marked window rows sends one close for each window id, then reads the windows again", async (t) => {
  const key = (id: string, prompt: Record<string, unknown>) => ({ kind: "leaf", steps: [{ invocation: { id, prompt }, runs_in: "content", count_rule: "ignore" }] });
  const list_modes = { list_window: { kind: "branch", children: { x: key("window.close", { param: "id" }), "<C-a>": { kind: "leaf", steps: [{ invocation: { id: "list.select", args: { action: "all" } }, runs_in: "content", count_rule: "ignore" }] } } } };
  const commands = [{ id: "window.close", label: "Close window", intent: "", params: [{ name: "window", type: "string", rest: true, main: true, optional: true, values: { from: "windows" } }, { name: "id", type: "string", optional: true }] }];
  const page = await load_page(t, "window_runs", { extra_commands: commands, keymap: { ...INTO_LIST_KEYMAP, modes: { ...INTO_LIST_KEYMAP.modes, ...list_modes } }, list_modes, run_answer: async () => ({ ok: true }) });
  const host = page.post_start(TICKET, "window.close ");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  const asked = () => page.sent.filter((message) => message.type === "complete_items" && message.kind === "windows").length;
  await until(() => asked() === 1);
  page.item_asks[page.sent.filter((message) => message.type === "complete_items").findIndex((message) => message.kind === "windows")]!([2, 3, 4].map((number) => ({ number, id: number * 10, title: `window ${number}` })));
  await until(() => page.list.children.length === 3);
  page.press("Tab");
  await until(() => page.prompt.textContent === "window: ");
  assert.equal(page.prompt.textContent, "window: ");
  page.press("a", { ctrlKey: true });
  page.press("x");
  const runs = () => page.sent.filter((message) => message.type === "run").map((message) => (message as unknown as { invocations: { args: unknown }[] }).invocations[0]!.args);
  await until(() => runs().length === 3);
  assert.deepEqual(runs(), [{ id: "20" }, { id: "30" }, { id: "40" }]);
  await until(() => asked() === 2);
  assert.equal(asked(), 2, "the windows are read again after the closes");
});

test("a refused row stands alone: the other rows still go, and the note counts the refusal", async (t) => {
  const line = await marks_line(t, "quickmarks_refused", "quickmark.delete ", async (message) => ((message as { invocations: { args: { quickmark: string } }[] }).invocations[0]!.args.quickmark === "t" ? { ok: false, refusal: { id: "quickmark.delete", message: "Quickmark t is not saved, its key comes from quickmarks.toml and must be removed there" } } : { ok: true }));
  await line.answer("saved_quickmarks", ["g", "t", "w"]);
  line.press("Tab");
  await until(() => line.prompt.textContent === "quickmark: ");
  line.press("a", { ctrlKey: true });
  line.press("x");
  await until(() => line.runs().length === 3);
  assert.deepEqual(line.runs().map((run) => run[0]!.args.quickmark), ["g", "t", "w"]);
  await line.answer("saved_quickmarks", ["g", "w"]);
  await until(() => line.note.textContent.startsWith("2 done"));
  assert.equal(line.note.textContent, "2 done, 1 refused: Quickmark t is not saved, its key comes from quickmarks.toml and must be removed there");
});

test("a list of saved quickmarks asks for no other source, and acts on the saved ones with the cache it has", async (t) => {
  const line = await marks_line(t, "quickmarks_peek", "quickmark.delete ", async () => ({ ok: true }));
  await line.answer("saved_quickmarks", ["g", "w"]);
  line.press("Tab");
  await until(() => line.prompt.textContent === "quickmark: ");
  line.press("a", { ctrlKey: true });
  line.press("x");
  await until(() => line.runs().length === 2);
  await until(() => line.asks().length === 2);
  assert.deepEqual(line.asks(), ["saved_quickmarks", "saved_quickmarks"], "the saved quickmarks are the only cached source, so only they are read again");
  assert.deepEqual(line.runs().map((run) => run[0]!.args.quickmark), ["g", "w"], "both marked rows run with no fetch of the full table");
});

test("the full quickmark table, when it is cached, is read again with the saved ones", async (t) => {
  const line = await marks_line(t, "quickmarks_both", "quickmarks ", async () => ({ ok: true }));
  await line.answer("quickmarks", ["g", "t"]);
  line.press("Tab");
  await until(() => line.prompt.textContent === "quickmark: ");
  line.press("x");
  await until(() => line.runs().length === 1);
  await until(() => line.asks().length === 2);
  assert.deepEqual(line.asks(), ["quickmarks", "quickmarks"]);
});

test("an answer that comes after the line ended reads nothing again", async (t) => {
  let answer: (value: unknown) => void = () => {};
  const line = await marks_line(t, "marks_late", "mark.delete ", () => new Promise((resolve) => void (answer = resolve)));
  await line.answer("marks", ["a", "b"]);
  line.press("Tab");
  await until(() => line.prompt.textContent === "mark: ");
  line.press("x");
  await until(() => line.runs().length === 1);
  line.press("q");
  await until(() => line.to_parent.some((message) => JSON.stringify(message).includes("close")));
  answer({ ok: true });
  await settle();
  assert.deepEqual(line.asks(), ["marks"], "the ended line asks for nothing");
});

test("the second run waits for the first answer, and a verb key pressed meanwhile starts no second loop", async (t) => {
  const answers: ((value: unknown) => void)[] = [];
  const line = await marks_line(t, "marks_in_flight", "mark.delete ", () => new Promise((resolve) => void answers.push(resolve)));
  await line.answer("marks", ["a", "b", "c"]);
  line.press("Tab");
  await until(() => line.prompt.textContent === "mark: ");
  line.press("a", { ctrlKey: true });
  line.press("x");
  await until(() => line.runs().length === 1);
  await settle();
  assert.equal(line.runs().length, 1, "the second row waits for the first answer");
  line.press("x");
  await settle();
  assert.equal(line.runs().length, 1, "a second x starts no loop while the first one runs");
  answers[0]!({ ok: true });
  await until(() => line.runs().length === 2);
  answers[1]!({ ok: true });
  await until(() => line.runs().length === 3);
  await settle();
  assert.equal(line.runs().length, 3, "the ignored x sent nothing after the first loop passed row 2");
  answers[2]!({ ok: true });
  await line.answer("marks", ["a", "b", "c"]);
  line.press("x");
  await until(() => line.runs().length === 4);
  assert.equal(line.runs().length, 4, "a verb key works again once the loop settled");
});

test("an ask that fails mid-loop keeps the count of the rows done, names the kind's rows and still reads the marks again", async (t) => {
  let calls = 0;
  const line = await marks_line(t, "marks_ask_fails", "mark.delete ", async () => (++calls === 2 ? Promise.reject(new Error("port closed")) : { ok: true }));
  await line.answer("marks", ["a", "b", "c"]);
  line.press("Tab");
  await until(() => line.prompt.textContent === "mark: ");
  line.press("a", { ctrlKey: true });
  line.press("x");
  await until(() => line.runs().length === 3);
  await until(() => line.asks().filter((kind) => kind === "marks").length === 2);
  await line.answer("marks", ["a", "b", "c"]);
  await until(() => line.note.textContent.startsWith("2 done"));
  assert.equal(line.note.textContent, "2 done, 1 refused: could not change the mark rows");
  assert.deepEqual(line.asks(), ["marks", "marks"]);
});

test("a verb key pressed during a run changes nothing, so the highlight still moves to the row after the deleted one", async (t) => {
  const answers: ((value: unknown) => void)[] = [];
  const line = await marks_line(t, "marks_busy_state", "mark.delete ", () => new Promise((resolve) => void answers.push(resolve)));
  await line.answer("marks", ["a", "b"]);
  line.press("Tab");
  await until(() => line.prompt.textContent === "mark: ");
  line.press("x");
  await until(() => line.runs().length === 1);
  line.press("a", { ctrlKey: true });
  line.press("x");
  await settle();
  assert.equal(line.runs().length, 1, "the busy x sent nothing");
  answers[0]!({ ok: true });
  await line.answer("marks", ["b"]);
  await until(() => /b/.test(line.input.value));
  assert.match(line.input.value, /mark\.delete b/, "the highlight went to the row after the deleted one");
});

test("the guard holds until the rows are read again, so a key pressed before the re-read does not delete the same mark twice", async (t) => {
  const line = await marks_line(t, "marks_busy_refresh", "mark.delete ", async () => ({ ok: true }));
  await line.answer("marks", ["a", "b"]);
  line.press("Tab");
  await until(() => line.prompt.textContent === "mark: ");
  line.press("x");
  await until(() => line.runs().length === 1);
  await until(() => line.asks().filter((kind) => kind === "marks").length === 2);
  line.press("x");
  await settle();
  assert.equal(line.runs().length, 1, "the stale row a is not deleted again before the re-read lands");
  await line.answer("marks", ["b"]);
  await until(() => /mark\.delete b/.test(line.input.value));
  line.press("x");
  await until(() => line.runs().length === 2);
  assert.deepEqual(line.runs()[1], [{ id: "mark.delete", args: { mark: "b" } }]);
});

// The list chunk (`cmdline_list.js`) loads when Tab starts list mode. These drive a key against each state of that load.
const LIST_UNAVAILABLE = "list keys unavailable";

test("a verb key pressed before the list chunk lands waits, then runs on the highlighted row once it lands", async (t) => {
  const { press, sent, list_tags, land_list } = await keys_line(t, "list_chunk_hold", { list_chunk: "waits", run_answer: async () => ({ ok: true }) });
  assert.deepEqual(list_tags, ["cmdline_list.js"], "Tab started the load");
  press("x");
  await settle();
  assert.equal(sent.some((message) => message.type === "run"), false, "nothing runs while the chunk is on its way");
  land_list();
  await until(() => sent.some((message) => message.type === "run"));
  assert.deepEqual(sent.filter((message) => message.type === "run"), [RUN_CLOSE]);
});

test("keys after a held list key replay in order once the chunk lands", async (t) => {
  const { press, sent, land_list, input } = await keys_line(t, "list_chunk_order", { list_chunk: "waits", run_answer: async () => ({ ok: true }) });
  press(" ");
  press(" ");
  press("x");
  await settle();
  assert.equal(sent.some((message) => message.type === "run"), false);
  land_list();
  await until(() => sent.some((message) => message.type === "run"));
  const [run] = sent.filter((message) => message.type === "run") as unknown as { invocations: { args: { tabs: string } }[] }[];
  assert.equal(run!.invocations[0]!.args.tabs, "1 2", "both marks were set before the verb ran");
  assert.ok(input.value.length > 0);
});

test("a list key still held after the hold limit says the list keys are unavailable and runs nothing", async (t) => {
  const { press, sent, note } = await keys_line(t, "list_chunk_limit", { list_chunk: "waits" });
  press("x");
  await until(() => note.textContent === LIST_UNAVAILABLE);
  assert.equal(note.textContent, LIST_UNAVAILABLE, "the note appeared");
  assert.equal(sent.some((message) => message.type === "run"), false);
});

test("a failed list chunk shows the note for a list key, keeps the keys that need no chunk and starts no second load", async (t) => {
  const { press, sent, note, list_tags, body_classes, prompt } = await keys_line(t, "list_chunk_fails", { list_chunk: "fails" });
  press("x");
  await until(() => note.textContent === LIST_UNAVAILABLE);
  assert.equal(note.textContent, LIST_UNAVAILABLE, "the note appeared");
  assert.equal(sent.some((message) => message.type === "run"), false);
  assert.equal(press("j"), true, "list.move needs no chunk");
  press("i");
  assert.equal(body_classes.has("desertfox-cmdline-list"), false);
  press("Tab");
  await until(() => prompt.textContent === "tab: ");
  press(" ");
  await until(() => note.textContent === LIST_UNAVAILABLE);
  assert.equal(note.textContent, LIST_UNAVAILABLE, "the note appeared");
  assert.deepEqual(list_tags, ["cmdline_list.js"], "a failed load is not tried again on the line");
});

test("a list key held for a chunk that then fails runs as unavailable at once and does not wait out the hold limit", async (t) => {
  const { press, note, fail_list, sent } = await keys_line(t, "list_chunk_fails_late", { list_chunk: "waits" });
  press("x");
  await settle();
  fail_list();
  await until(() => note.textContent === LIST_UNAVAILABLE);
  assert.equal(note.textContent, LIST_UNAVAILABLE, "the note appeared");
  assert.equal(sent.some((message) => message.type === "run"), false);
});

test("closing the line while the list chunk loads leaves the landing chunk nothing to redraw", async (t) => {
  const { press, host, land_list, counted, sent } = await keys_line(t, "list_chunk_close", { list_chunk: "waits" });
  press("x");
  press("q");
  await until(() => host.received.some((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "close"));
  assert.ok(host.received.some((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "close"), "the line closed");
  const redraws = counted.redraws;
  land_list();
  await settle();
  assert.equal(counted.redraws, redraws, "the closed loader does not call the page");
  assert.equal(sent.some((message) => message.type === "run"), false, "the held key never runs");
});

test("entering list mode a second time loads the chunk once", async (t) => {
  const { press, list_tags, sent, body_classes } = await keys_line(t, "list_chunk_twice", { run_answer: async () => ({ ok: true }) });
  assert.deepEqual(list_tags, ["cmdline_list.js"]);
  press("i");
  assert.equal(body_classes.has("desertfox-cmdline-list"), false);
  press("Tab");
  await until(() => body_classes.has("desertfox-cmdline-list"));
  press("x");
  await until(() => sent.some((message) => message.type === "run"));
  assert.deepEqual(list_tags, ["cmdline_list.js"], "no second script tag");
});

test("a verb held for the chunk runs once, and the guard and the re-read still follow it", async (t) => {
  const answers: ((value: unknown) => void)[] = [];
  const line = await marks_line(t, "list_chunk_guard", "mark.delete ", () => new Promise((resolve) => void answers.push(resolve)), { list_chunk: "waits" });
  await line.answer("marks", ["a", "b"]);
  line.press("Tab");
  await until(() => line.prompt.textContent === "mark: ");
  line.press("x");
  await settle();
  assert.equal(line.runs().length, 0);
  line.land_list();
  await until(() => line.runs().length === 1);
  line.press("x");
  await settle();
  assert.equal(line.runs().length, 1, "the verb guard is on while the run is in flight");
  answers[0]!({ ok: true });
  await until(() => line.asks().filter((kind) => kind === "marks").length === 2);
  await line.answer("marks", ["b"]);
  await until(() => /mark\.delete b/.test(line.input.value));
  line.press("x");
  await until(() => line.runs().length === 2);
  assert.deepEqual(line.runs()[1], [{ id: "mark.delete", args: { mark: "b" } }]);
});

test("a verb held for the chunk never runs after the line left list mode", async (t) => {
  const { press, sent, land_list, body_classes } = await keys_line(t, "list_chunk_left", { list_chunk: "waits", run_answer: async () => ({ ok: true }) });
  press("x");
  press("Escape");
  assert.equal(body_classes.has("desertfox-cmdline-list"), false, "Escape left list mode at once");
  land_list();
  await settle();
  assert.equal(sent.some((message) => message.type === "run"), false);
});

test("a chunk that lands after the hold limit takes the unavailable note away", async (t) => {
  const { press, note, land_list } = await keys_line(t, "list_chunk_slow", { list_chunk: "waits" });
  press("x");
  await until(() => note.textContent === LIST_UNAVAILABLE);
  assert.equal(note.textContent, LIST_UNAVAILABLE, "the note appeared");
  land_list();
  await until(() => note.textContent !== LIST_UNAVAILABLE);
  assert.notEqual(note.textContent, LIST_UNAVAILABLE);
});

test("keys queued behind a verb held for the chunk are dropped when list mode ends, and none reaches the page as a late key", async (t) => {
  const { press, host, land_list, sent } = await keys_line(t, "list_chunk_queue_close", { list_chunk: "waits", run_answer: async () => ({ ok: true }) });
  press("x");
  press("x");
  press("x");
  press("q");
  await until(() => host.received.some((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "close"));
  land_list();
  await settle();
  host.port.postMessage({ desertfox_cmdline: { kind: "drain" } });
  await until(() => late_keys_of(host.received) !== undefined);
  assert.deepEqual(late_keys_of(host.received), [], "no held x goes back to the page");
  assert.equal(sent.some((message) => message.type === "run"), false);
});

test("keys queued behind a held verb never type into the line after Escape leaves list mode", async (t) => {
  const { press, input, land_list, sent } = await keys_line(t, "list_chunk_queue_escape", { list_chunk: "waits", run_answer: async () => ({ ok: true }) });
  const before = input.value;
  press("x");
  press("j");
  press("Escape");
  land_list();
  await settle();
  assert.equal(input.value, before);
  assert.equal(sent.some((message) => message.type === "run"), false);
});

test("keys held behind a Tab that waits for rows never type or leave as late keys when Escape closes the line", async (t) => {
  const { input, host, answer, press, sent } = await ranked_line(t, "hold_tab_escape", "open git", undefined, INTO_LIST_KEYMAP);
  press("Tab");
  press("j");
  press("x");
  press("Escape");
  await until(() => host.received.some((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "close"));
  answer([ranked_row("GitHub", "https://github.com/")]);
  await settle();
  assert.equal(input.value, "open git");
  host.port.postMessage({ desertfox_cmdline: { kind: "drain" } });
  await until(() => late_keys_of(host.received) !== undefined);
  assert.deepEqual(late_keys_of(host.received), [], "no held key goes back to the page");
  assert.equal(sent.some((message) => message.type === "run"), false);
});

test("a Tab held for rows with Enter behind it still sends Enter as a late key when the line closes", async (t) => {
  const { host, press, answer } = await ranked_line(t, "hold_tab_enter", "open git", undefined, INTO_LIST_KEYMAP);
  press("Tab");
  press("Enter");
  press("c", { ctrlKey: true });
  await until(() => host.received.some((data) => (data as { desertfox_cmdline: { kind: string } }).desertfox_cmdline.kind === "close"));
  answer([ranked_row("GitHub", "https://github.com/")]);
  host.port.postMessage({ desertfox_cmdline: { kind: "drain" } });
  await until(() => late_keys_of(host.received) !== undefined);
  assert.deepEqual(late_keys_of(host.received), ["<Enter>"]);
});

test("a Tab queued behind another row key still takes the keys after it when Escape closes the line", async (t) => {
  const { host, press } = await ranked_line(t, "hold_down_tab_escape", "open git", undefined, INTO_LIST_KEYMAP);
  // Alt+Down waits for the same rows but never starts list mode, so the Tab behind it is a queued key, not the held one.
  press("ArrowDown", { altKey: true });
  press("Tab");
  press("j");
  press("x");
  press("Escape");
  host.port.postMessage({ desertfox_cmdline: { kind: "drain" } });
  await until(() => late_keys_of(host.received) !== undefined);
  assert.deepEqual(late_keys_of(host.received), []);
});

test("a Tab held for rows with Shift+Enter behind it still sends Shift+Enter as a late key when the line closes", async (t) => {
  const { host, press } = await ranked_line(t, "hold_tab_shift_enter", "open git", undefined, INTO_LIST_KEYMAP);
  press("Tab");
  press("Enter", { shiftKey: true });
  press("c", { ctrlKey: true });
  host.port.postMessage({ desertfox_cmdline: { kind: "drain" } });
  await until(() => late_keys_of(host.received) !== undefined);
  assert.deepEqual(late_keys_of(host.received), ["<S-Enter>"]);
});

test("opening the picker from a held verb does not end list mode for the keys queued behind it", async (t) => {
  const picker_key = { kind: "leaf", steps: [{ invocation: { id: "tab.act", args: { action: "group" }, prompt: { param: "group" } }, runs_in: "content", count_rule: "ignore" }] };
  const { press, input, prompt, land_list } = await keys_line(t, "list_chunk_picker", { list_chunk: "waits", extra_keys: { z: picker_key } });
  press("z");
  press("y");
  land_list();
  await until(() => prompt.textContent === "group: ");
  await until(() => input.value.includes("y"));
  assert.equal(prompt.textContent, "group: ");
  assert.ok(input.value.includes("y"), "the key behind the verb typed into the picker");
});

test("keys held behind a Tab that waits for the newest rows never replay after Escape hides the old rows", async (t) => {
  const { input, rank_port, answer, press, sent } = await ranked_line(t, "hold_tab_escape_stale", "open g", undefined, INTO_LIST_KEYMAP);
  input.value = "open gi";
  input.selectionStart = input.selectionEnd = input.value.length;
  press("i");
  // The rows of `g` land, so they show while the rows of `gi` load, and Escape hides them instead of closing the line.
  answer([ranked_row("Old", "https://old.test/")]);
  await until(() => rank_port.posted.length === 2);
  press("Tab");
  press("j");
  press("x");
  press("Escape");
  answer([ranked_row("Gitea", "https://gitea.test/")]);
  await settle();
  assert.equal(input.value, "open gi");
  assert.equal(sent.some((message) => message.type === "run"), false);
});

// The rows of "open g" show while the rows of "open gi" load, so Alt+Down waits for them and Escape hides the old rows instead of closing the line.
async function line_with_rows_loading(t: TestContext, tag: string) {
  const line = await ranked_line(t, tag, "open g", undefined, INTO_LIST_KEYMAP);
  line.press("i");
  line.answer([ranked_row("Old", "https://old.test/")]);
  await until(() => line.rank_port.posted.length === 2);
  return line;
}

for (const [name, keys] of [["Alt+Down, Tab, Escape", ["Tab"]], ["Alt+Down, Escape", []]] as const) {
  test(`${name}: a held Alt+Down never cycles the line or shows the list once the rows land`, async (t) => {
    const { input, answer, press, sent, body_classes, list } = await line_with_rows_loading(t, `hold_alt_down_escape_${keys.length}`);
    press("ArrowDown", { altKey: true });
    for (const key of keys) press(key);
    press("Escape");
    answer([ranked_row("GitHub", "https://github.com/"), ranked_row("Gitea", "https://gitea.test/")]);
    await settle();
    assert.equal(input.value, "open gi");
    assert.equal(body_classes.has("desertfox-cmdline-list"), false);
    assert.equal(list.children.length, 0);
    assert.equal(sent.some((message) => message.type === "run"), false);
  });
}

test("a held binding whose later step is a row command is dropped when Escape hides the list", async (t) => {
  const clear_then_next = { kind: "leaf", steps: [{ invocation: { id: "cmdline.clear" }, runs_in: "content", count_rule: "ignore" }, { invocation: { id: "cmdline.next_completion" }, runs_in: "content", count_rule: "ignore" }] };
  const keymap = { ...INTO_LIST_KEYMAP, modes: { ...INTO_LIST_KEYMAP.modes, cmdline: { kind: "branch", children: { ...(INTO_LIST_KEYMAP.modes.cmdline as { children: Record<string, unknown> }).children, "<C-x>": clear_then_next } } } };
  const line = await ranked_line(t, "hold_multi_step_escape", "open g", undefined, keymap as unknown as typeof INTO_LIST_KEYMAP);
  line.press("i");
  line.answer([ranked_row("Old", "https://old.test/")]);
  await until(() => line.rank_port.posted.length === 2);
  line.press("ArrowDown", { altKey: true });
  line.press("x", { ctrlKey: true });
  line.press("Escape");
  line.answer([ranked_row("GitHub", "https://github.com/")]);
  await settle();
  assert.equal(line.input.value, "open gi");
  assert.equal(line.list.children.length, 0);
});

test("a letter held behind an Alt+Down still types when Escape drops the Alt+Down", async (t) => {
  const { input, answer, press } = await line_with_rows_loading(t, "hold_letter_alt_down_escape");
  press("ArrowDown", { altKey: true });
  press("x");
  press("Escape");
  answer([ranked_row("GitHub", "https://github.com/")]);
  await settle();
  assert.equal(input.value, "open gix");
});

test("a host close while keys wait for the list chunk sends none of them to the page", async (t) => {
  const { press, host, land_list, input, sent } = await keys_line(t, "list_chunk_host_close", { list_chunk: "waits" });
  press("x");
  press("j");
  const before = input.value;
  host.port.postMessage({ desertfox_cmdline: { kind: "drain" } });
  await until(() => late_keys_of(host.received) !== undefined);
  land_list();
  await settle();
  assert.deepEqual(late_keys_of(host.received), []);
  assert.equal(input.value, before);
  assert.equal(sent.some((message) => message.type === "run"), false);
});

test("a paste that leaves list mode while keys wait for the list chunk drops them", async (t) => {
  const { press, input, input_listeners, land_list, sent } = await keys_line(t, "list_chunk_paste", { list_chunk: "waits", run_answer: async () => ({ ok: true }) });
  press("x");
  press("j");
  // Ctrl+V is no list key, so the browser pastes, and the line sees only the input event.
  assert.equal(press("v", { ctrlKey: true }), false);
  input.value += "zz";
  input.selectionStart = input.selectionEnd = input.value.length;
  input_listeners.input!({});
  const pasted = input.value;
  land_list();
  await settle();
  assert.equal(input.value, pasted);
  assert.equal(sent.some((message) => message.type === "run"), false);
});

test("a submit replayed from the queue sends the keys after it to the page as late keys", async (t) => {
  const submit_key = { kind: "leaf", steps: [{ invocation: { id: "cmdline.submit" }, runs_in: "content", count_rule: "ignore" }] };
  const { press, host, land_list } = await keys_line(t, "list_chunk_replayed_submit", { list_chunk: "waits", extra_keys: { "<Enter>": submit_key } });
  press(" ");
  press("Enter");
  press("a");
  land_list();
  await until(() => host.submits().length === 1);
  host.port.postMessage({ desertfox_cmdline: { kind: "drain" } });
  await until(() => late_keys_of(host.received) !== undefined);
  assert.deepEqual(late_keys_of(host.received), ["a"]);
});

test("keys typed in order after a held list key keep their text when a replayed key leaves list mode", async (t) => {
  const { press, input, land_list, body_classes } = await keys_line(t, "list_chunk_typed_after", { list_chunk: "waits" });
  press(" ");
  press("Backspace");
  press("h");
  press("e");
  land_list();
  await until(() => input.value.endsWith("he"));
  assert.ok(input.value.endsWith("he"), input.value);
  assert.equal(body_classes.has("desertfox-cmdline-list"), false);
});

test("Tab, i and Enter typed while the tabs load still submit once the rows land", async (t) => {
  const key = (id: string, args?: Record<string, unknown>) => ({ kind: "leaf", steps: [{ invocation: { id, ...(args && { args }) }, runs_in: "content", count_rule: "ignore" }] });
  const list_tab = { kind: "branch", children: { i: key("list.leave", { to: "type" }) } };
  const page = await load_page(t, "hold_tab_leave_enter", { with_tab_command: true, keymap: { ...INTO_LIST_KEYMAP, modes: { ...INTO_LIST_KEYMAP.modes, list_tab } }, list_modes: { list_tab } });
  const host = page.post_start(TICKET, "tab ");
  await host.opened();
  host.port.postMessage({ desertfox_cmdline: { kind: "focused" } });
  await until(() => page.model_ports.length === 1);
  await settle();
  page.press("Tab");
  page.press("i");
  page.press("Enter");
  assert.deepEqual(host.submits(), []);
  page.model_ports[0]!.deliver({ type: "snapshot", rev: 0, tabs: [ROW, { ...ROW, id: 2, index: 1, title: "Alpine" }], groups: [] });
  await until(() => host.submits().length === 1);
  assert.equal(host.submits().length, 1);
});

test("navigation replayed after the hold limit keeps the unavailable note", async (t) => {
  const { press, note, input } = await keys_line(t, "list_chunk_note_motion", { list_chunk: "waits" });
  const before = input.value;
  press("x");
  press("j");
  await until(() => input.value !== before);
  assert.notEqual(input.value, before, "j replayed and moved the highlight");
  assert.equal(note.textContent, LIST_UNAVAILABLE);
});

test("list.select clear does not wait for the chunk, so a leave after it runs at once", async (t) => {
  const key = { kind: "leaf", steps: [{ invocation: { id: "list.select", args: { action: "clear" } }, runs_in: "content", count_rule: "ignore" }, { invocation: { id: "list.leave", args: { to: "type" } }, runs_in: "content", count_rule: "ignore" }] };
  const { press, body_classes } = await keys_line(t, "list_chunk_clear", { list_chunk: "waits", extra_keys: { z: key } });
  press("z");
  assert.equal(body_classes.has("desertfox-cmdline-list"), false, "left list mode without waiting for the chunk");
});

test("a chunk that lands after the line left list mode takes the unavailable note away", async (t) => {
  const { press, note, land_list, body_classes } = await keys_line(t, "list_chunk_note_typing", { list_chunk: "waits" });
  press("x");
  await until(() => note.textContent === LIST_UNAVAILABLE);
  assert.equal(note.textContent, LIST_UNAVAILABLE, "the note appeared");
  press("i");
  assert.equal(body_classes.has("desertfox-cmdline-list"), false);
  land_list();
  await until(() => note.textContent !== LIST_UNAVAILABLE);
  assert.notEqual(note.textContent, LIST_UNAVAILABLE);
});
