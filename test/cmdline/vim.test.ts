// Vim mode in the command line page: the real page, session, default keymap and vim chunk over a plain input. The test decides when the chunk's script lands.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { create_list_ops } from "../../src/cmdline/list_ops.ts";
import { VIM_CHUNK } from "../../src/cmdline/vim_types.ts";
import type { VimChunkApi } from "../../src/cmdline/vim_types.ts";
import { line_list_modes } from "../../src/background/cmdline_service.ts";
import { COMPILED_KEYMAP_STORAGE_KEY } from "../../src/shared/prefix_tree.ts";
import { compiled_default_keymap } from "../support/default_keymap_tree.ts";
import { plain_box } from "../support/plain_box.ts";

const NOT_HERE = "Vim mode does not work in this line yet";
const NEEDS_MODULE = "Vim mode here needs a newer browser module";
const NO_FIND = "Vim mode does not work in the search of a panel or the tab strip";
const UNAVAILABLE = "vim mode unavailable";
const TAB_COMMAND = { id: "tab.switch", name: "tab", label: "Switch tab", intent: "Switch tab.", params: [{ name: "tab", type: "string", rest: true, main: true, values: { from: "tabs" } }] };
const TAB_ROW = { id: 1, window_id: 10, index: 0, title: "Alpha", url: "https://a.example/", last_accessed: 1, active: false, pinned: false, audible: false, muted: false, discarded: false, hidden: false };

type Listener = (event: Record<string, unknown>) => void;
type Registers = Record<string, { text: string; linewise: boolean }>;
type Setup = { on_escape?: boolean; chunk?: "loads" | "fails" | "waits"; panel?: boolean; panel_rejects?: boolean; no_vim?: string; search?: "forward"; text?: string; tokens?: string[]; history?: string[]; registers?: Registers; slow_registers?: boolean; list_chunk?: "loads" | "waits" };

const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition: () => boolean, what: string): Promise<void> {
  for (let waited = 0; !condition(); waited += 5) {
    if (waited > 6000) assert.fail(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

let page_count = 0;

async function open_line(t: TestContext, { on_escape = true, chunk = "loads", panel = false, panel_rejects = false, no_vim, search, text = "", tokens = [], history = [], registers = {}, slow_registers = false, list_chunk = "loads" }: Setup = {}) {
  const listeners: Record<string, Listener[]> = {};
  const listen = (scope: string) => (type: string, listener: Listener) => void (listeners[`${scope}.${type}`] ??= []).push(listener);
  const fire = (name: string, event: Record<string, unknown> = {}) => listeners[name]?.forEach((listener) => listener(event));
  const element = () => {
    const made = {
      className: "",
      textContent: "",
      hidden: false,
      offsetHeight: 0,
      children: [] as { className: string }[],
      dataset: {} as Record<string, string>,
      style: { setProperty: () => {} },
      remove: () => {},
      before: () => {},
      setAttribute: () => {},
      getAttribute: () => undefined,
      addEventListener: () => {},
      append: (...nodes: never[]) => void made.children.push(...nodes),
      replaceChildren: (...nodes: never[]) => void (made.children = nodes),
    };
    return made;
  };
  const elements = new Map<string, ReturnType<typeof element>>();
  const at = (selector: string) => elements.get(selector) ?? (elements.set(selector, element()), elements.get(selector)!);
  const { box, exec } = plain_box("", 0, () => fire("input.input"));
  const input = Object.assign(box, { focus: () => {}, addEventListener: listen("input") });
  const body_classes = new Set<string>();

  // Script tags, and the vim tag a test lands or fails by hand.
  let vim_tag: { onload: () => void; onerror: () => void } | undefined;
  const vim_tags: string[] = [];
  const scope = globalThis as Record<string, unknown>;
  delete scope[VIM_CHUNK.global];
  const land = async () => {
    const { create_line_vim } = (await import("../../src/cmdline/vim_chunk.ts")) as unknown as VimChunkApi;
    scope[VIM_CHUNK.global] = { create_line_vim };
    vim_tag!.onload();
    await settle(0);
  };
  const append = (tag: { src?: string; onload: () => void; onerror: () => void }) => {
    if (tag.src === VIM_CHUNK.file) {
      vim_tags.push(tag.src);
      vim_tag = tag;
      if (chunk === "loads") void land();
      else if (chunk === "fails") queueMicrotask(() => tag.onerror());
    } else if (tag.src === "cmdline_list.js" && list_chunk === "loads") {
      scope.desertfox_cmdline_list = { create_list_ops };
      queueMicrotask(() => tag.onload());
    }
  };

  const keymap = compiled_default_keymap();
  const opened = {
    history,
    sources: { search_engines: [], containers: [] },
    container_stores: [],
    commands: [{ id: "my.jira", name: "jira", label: "Jira", intent: "" }, { id: "my.join", name: "join", label: "Join", intent: "" }, TAB_COMMAND],
    command_aliases: {},
    theme_names: [],
    font_names: [],
    help_ids: [],
    window_id: 10,
    all_windows: false,
    statusbar_widgets: [],
    keys: {},
    list_modes: line_list_modes(keymap),
    status: { url: "", tab_index: 0, tab_count: 1 },
    vim_on_escape: on_escape,
  };
  const sent: { type: string; [field: string]: unknown }[] = [];
  const register_answers: (() => void)[] = [];
  const answer = (message: { type: string; name?: string; text?: string; linewise?: boolean }): unknown => {
    if (message.type === "open_cmdline") return opened;
    if (message.type === "open_panel_cmdline") return { ...opened, ...(no_vim !== undefined && { no_vim, vim_on_escape: false }), text: "", mode: "normal", place: "bottom" };
    if (message.type === "register_read") return registers[message.name!];
    if (message.type === "register_yank") registers['"'] = registers[message.name || '"'] = { text: message.text!, linewise: message.linewise! };
    return message.type === "run" ? { ok: true } : undefined;
  };
  let deliver_tabs: ((message: unknown) => void) | undefined;
  let closed_window = false;
  const to_parent: unknown[] = [];
  const page_window: Record<string, unknown> = { addEventListener: listen("window"), close: () => void (closed_window = true) };
  page_window.parent = panel ? page_window : { postMessage: (message: unknown) => void to_parent.push(message) };
  Object.assign(globalThis, {
    window: page_window,
    document: {
      querySelector: (selector: string) => (selector === "#line" ? input : at(selector)),
      addEventListener: listen("document"),
      createElement: element,
      execCommand: (command: never, _ui: boolean, inserted?: string) => exec(command, inserted),
      hasFocus: () => false,
      head: { append },
      documentElement: { style: {} },
      body: { dataset: {}, style: {}, classList: { toggle: (name: string, on: boolean) => void (on ? body_classes.add(name) : body_classes.delete(name)) } },
    },
    browser: {
      runtime: {
        getURL: (path: string) => `https://extension.test/${path}`,
        sendMessage: async (message: { type: string }) => {
          sent.push(message);
          if (panel_rejects && message.type === "open_panel_cmdline") throw new Error("the background went away");
          if (slow_registers && message.type === "register_read") await new Promise<void>((resolve) => void register_answers.push(resolve));
          return answer(message);
        },
        connect: () => ({ postMessage: () => {}, disconnect: () => {}, onMessage: { addListener: (listener: (message: unknown) => void) => void (deliver_tabs = listener) }, onDisconnect: { addListener: () => {} } }),
      },
      storage: { local: { get: async () => ({ [COMPILED_KEYMAP_STORAGE_KEY]: keymap }) }, onChanged: { addListener: () => {} } },
    },
  });
  await import(`${new URL("../../src/cmdline/page.ts", import.meta.url).href}?vim_${page_count++}`);

  const channel = new MessageChannel();
  t.after(() => (channel.port1.close(), channel.port2.close()));
  const from_page: { kind: string; [field: string]: unknown }[] = [];
  channel.port1.onmessage = ({ data }) => void from_page.push(data.desertfox_cmdline);
  const post = (message: unknown) => channel.port1.postMessage({ desertfox_cmdline: message });
  if (panel) await until(() => sent.some(({ type }) => type === "open_panel_cmdline"), "the panel to ask for its data");
  else {
    await until(() => to_parent.length === 1, "the page to say ready");
    fire("window.message", { data: { desertfox_cmdline: { kind: "start", ticket: "good", text, tokens, mode: "normal", search } }, ports: [channel.port2] });
    await until(() => from_page.some(({ kind }) => kind === "opened"), "the line to open");
    post({ kind: "focused" });
  }
  await settle();

  // One key as Firefox delivers it: the page's listener first, then the typing that nothing cancelled.
  const press = (...keys: string[]) => {
    for (const name of keys) {
      const [, mods = "", key] = /^(?:([ACS])-)?(.+)$/s.exec(name)!;
      let cancelled = false;
      const event = { isTrusted: true, isComposing: false, key, code: "", altKey: mods === "A", ctrlKey: mods === "C", shiftKey: mods === "S", metaKey: false, preventDefault: () => void (cancelled = true) };
      fire("input.keydown", event);
      fire("document.keydown", event);
      if (cancelled || mods !== "") continue;
      if ([...key!].length === 1) exec("insertText", key);
      else if (key === "Backspace") exec("delete");
    }
  };
  const kinds = () => from_page.map(({ kind }) => kind);
  return {
    input, press, post, sent, from_page, vim_tags, land, body_classes,
    before_input: (event: Record<string, unknown>) => fire("input.beforeinput", event),
    fail: () => vim_tag!.onerror(),
    is_closed: () => kinds().includes("close"),
    was_window_closed: () => closed_window,
    label: () => at("#vim").textContent,
    note: () => at("#note").textContent,
    prompt: () => at(".desertfox-cmdline-prompt").textContent,
    rows: () => at("#list").children.length,
    selected: () => at("#list").children.findIndex((row) => / desertfox-cmdline-selected/.test(row.className)),
    runs: () => sent.filter(({ type }) => type === "run"),
    answer_registers: () => register_answers.splice(0).forEach((resolve) => resolve()),
    deliver_tabs: (...titles: string[]) => deliver_tabs!({ type: "snapshot", rev: 0, tabs: titles.map((title, index) => ({ ...TAB_ROW, id: index + 1, index, title })), groups: [] }),
    has_tab_port: () => deliver_tabs !== undefined,
  };
}

type Line = Awaited<ReturnType<typeof open_line>>;
const caret = ({ input }: Line) => input.selectionStart;

test("with the setting off and no vim key pressed, nothing of vim mode shows or loads and Escape works as before", async (t) => {
  const line = await open_line(t, { on_escape: false });
  line.press("j");
  assert.deepEqual([line.rows(), line.label(), line.vim_tags], [2, "", []]);
  line.press("Escape");
  assert.deepEqual([line.rows(), line.is_closed(), line.label()], [0, false, ""], "the first Escape closes the list");
  line.press("Escape");
  await until(line.is_closed, "the second Escape to close the line");
  assert.deepEqual(line.vim_tags, []);
});

test("with the setting on, the line shows VIM [I], Escape keeps the list and shows VIM [N], and a second Escape closes the line", async (t) => {
  const line = await open_line(t);
  assert.equal(line.label(), "VIM [I]");
  line.press("j");
  line.press("Escape");
  assert.deepEqual([line.label(), line.rows(), line.is_closed()], ["VIM [N]", 2, false]);
  line.press("Escape");
  await until(line.is_closed, "the second Escape to close the line");
});

test("vim keys edit the line, the list follows, and the insert of the session goes back to VIM [N]", async (t) => {
  const line = await open_line(t);
  line.press(..."one jixx", "Escape");
  assert.equal(caret(line), 8, "the cursor stays where the typing left it");
  line.press("b", "c", "w");
  assert.deepEqual([line.input.value, line.label()], ["one ", "VIM [I]"]);
  line.press(..."two", "Escape");
  assert.deepEqual([line.input.value, line.label()], ["one two", "VIM [N]"]);
  line.press("u");
  assert.equal(line.input.value, "one jixx");
  line.press("0", "d", "w");
  assert.equal(line.input.value, "jixx");
  line.press("$", "x", "x", "r", "r");
  assert.deepEqual([line.input.value, line.rows()], ["jr", 1], "jira alone matches the edited word");
});

test("the first Escape leaves the cursor where it is, and Escape from an insert begun in VIM [N] steps left", async (t) => {
  const line = await open_line(t);
  line.press(..."abcd");
  line.input.setSelectionRange(2, 2);
  line.press("Escape", "x");
  assert.deepEqual([line.input.value, caret(line)], ["abd", 2], "x deletes the character after the cursor, as in a page field");
  line.press("i", "X", "Escape");
  assert.deepEqual([line.input.value, caret(line)], ["abXd", 2]);
});

test("Alt+N enters the mode with the setting off, and Escape from its insert returns to it", async (t) => {
  const line = await open_line(t, { on_escape: false });
  line.press(..."ab", "A-n");
  await until(() => line.label() === "VIM [N]", "the chunk to land");
  line.press("A", "c", "Escape");
  assert.deepEqual([line.input.value, line.label()], ["abc", "VIM [N]"]);
  line.press("Escape");
  await until(line.is_closed, "Escape to close the line");
});

test("j and k do what Down and Up do: the list once the line was edited, the history on a fresh line", async (t) => {
  const by_vim = await open_line(t);
  by_vim.press("j", "Escape", "j", "j");
  const by_arrows = await open_line(t, { on_escape: false });
  by_arrows.press("j", "ArrowDown", "ArrowDown");
  assert.deepEqual([by_vim.input.value, by_vim.selected(), by_vim.label()], [by_arrows.input.value, by_arrows.selected(), "VIM [N]"]);
  by_vim.press("k");
  by_arrows.press("ArrowUp");
  assert.deepEqual([by_vim.input.value, by_vim.selected()], [by_arrows.input.value, by_arrows.selected()]);

  const fresh = await open_line(t, { history: ["first", "second", "third"] });
  fresh.press("Escape", "k", "k");
  assert.equal(fresh.input.value, "second");
  fresh.press("j");
  assert.equal(fresh.input.value, "third");
  fresh.press("2", "k");
  assert.equal(fresh.input.value, "first");
});

test("entering the mode and a preview keep the selected row for the next key", async (t) => {
  const line = await open_line(t);
  line.press("j", "ArrowDown");
  const selected = line.selected();
  line.press("Escape");
  assert.equal(line.selected(), selected, "Escape");
  line.press("j", "k");
  assert.equal(line.selected(), selected, "j and k");
});

test("the line's own keys keep their meaning in VIM [N] and end a half-typed command", async (t) => {
  const line = await open_line(t);
  line.press(..."jira", "Escape", "d", "ArrowUp", "x");
  assert.equal(line.input.value, "jir", "x deleted one character, so the d was dropped");
  line.press("C-u");
  assert.deepEqual([line.input.value, line.label()], ["", "VIM [N]"]);
  line.press("i", ..."jira", "Escape", "v", "Enter");
  await until(() => line.from_page.some(({ kind }) => kind === "submit"), "Enter to run the line");
});

test("u after history or completion replaced the text takes back no older edit, and the next edit undoes again", async (t) => {
  const line = await open_line(t, { history: ["recalled text"] });
  line.press(..."ab", "Escape", "x");
  assert.equal(line.input.value, "a");
  line.press("C-u", "A-n");
  const recalled = await open_line(t, { history: ["recalled text"] });
  recalled.press("Escape", "k", "u");
  assert.deepEqual([recalled.input.value, recalled.note()], ["recalled text", "Nothing to undo"]);
  recalled.press("0", "d", "w");
  assert.deepEqual([recalled.input.value, recalled.note()], ["text", ""], "the note went with the next key");
  recalled.press("u");
  assert.equal(recalled.input.value, "recalled text");

  const completed = await open_line(t);
  completed.press("j", "Escape", "x", "i", "j", "Escape", "j");
  const previewed = completed.input.value;
  assert.notEqual(previewed, "j");
  completed.press("u");
  assert.equal(completed.input.value, previewed);
  completed.press("x", "u");
  assert.equal(completed.input.value, previewed);
});

test("a repeated change works after the line replaced the text", async (t) => {
  const line = await open_line(t, { history: ["one two three"] });
  line.press("Escape", "k", "0", "d", "w", "C-u", "j");
  assert.equal(line.input.value.trim(), "jira");
  line.press("0", ".");
  assert.equal(line.input.value, "");
});

test("keys typed while the chunk loads run in order once it lands", async (t) => {
  const line = await open_line(t, { on_escape: false, chunk: "waits" });
  line.press(..."one two", "A-n", "b", "c", "w", ..."new", "Escape", "0", "x");
  assert.deepEqual([line.input.value, line.label()], ["one two", ""], "nothing typed and nothing ran");
  await line.land();
  assert.deepEqual([line.input.value, line.label()], ["ne new", "VIM [N]"]);
  line.press("u", "u");
  assert.equal(line.input.value, "one two", "the replayed insert is one undo step of its command");
});

test("Escape and Enter typed while the chunk loads keep their place", async (t) => {
  const closing = await open_line(t, { chunk: "waits" });
  closing.press(..."ab", "Escape", "Escape", "j");
  await settle();
  assert.equal(closing.is_closed(), false);
  await closing.land();
  await until(closing.is_closed, "the second Escape to close the line");
  closing.post({ kind: "drain" });
  await until(() => closing.from_page.some(({ kind }) => kind === "drained"), "the late keys");
  assert.deepEqual(closing.from_page.find(({ kind }) => kind === "drained")!.tokens, ["j"], "the key after the close goes to the page");

  const running = await open_line(t, { chunk: "waits" });
  running.press(..."jirax", "Escape", "x", "Enter");
  await running.land();
  await until(() => running.from_page.some(({ kind }) => kind === "submit"), "Enter to run the edited line");
});

test("a chunk that fails before any key says so at once, and the line shows no mode and closes its list on Escape", async (t) => {
  const line = await open_line(t, { chunk: "fails" });
  await settle();
  assert.deepEqual([line.note(), line.label()], [UNAVAILABLE, ""]);
  line.press("j", "Escape");
  assert.deepEqual([line.rows(), line.is_closed()], [0, false], "Escape closes the list as without vim mode");
});

test("a chunk that fails runs no Enter that waited for it, and its note stays", async (t) => {
  const line = await open_line(t, { chunk: "waits" });
  line.press(..."jirax", "Escape", "x", "Enter");
  line.fail();
  await until(() => line.input.value === "jiraxx", "the held letter to type");
  await settle();
  assert.deepEqual([line.from_page.some(({ kind }) => kind === "submit"), line.note(), line.label()], [false, UNAVAILABLE, ""]);
});

test("a chunk that fails says so, types the keys that waited, and Escape closes the line again", async (t) => {
  const line = await open_line(t, { chunk: "waits" });
  line.press("j", "Escape", "o", "k");
  line.fail();
  await until(() => line.input.value === "jok", "the held keys to type");
  assert.equal(line.label(), "", "no label promises a mode");
  const refused = await open_line(t, { on_escape: false, chunk: "fails" });
  refused.press("A-n");
  await until(() => refused.note() === UNAVAILABLE, "the note");
  line.press("Escape");
  line.press("Escape");
  await until(line.is_closed, "Escape to close the line");
});

test("a chunk that never lands gives the keys back after the hold limit, and Escape closes the line", async (t) => {
  const line = await open_line(t, { chunk: "waits" });
  line.press("Escape", "o");
  await until(() => line.input.value === "o", "the hold limit to pass");
  line.press("Escape");
  line.press("Escape");
  await until(line.is_closed, "Escape to close the line");
});

const drained = async (line: Line) => {
  line.post({ kind: "drain" });
  await until(() => line.from_page.some(({ kind }) => kind === "drained"), "the late keys");
  return line.from_page.find(({ kind }) => kind === "drained")!.tokens;
};

test("a line that ends while the chunk loads drops the keys meant for vim mode, so none reaches the page", async (t) => {
  const line = await open_line(t, { chunk: "waits" });
  line.press("j", "Escape", "Tab", "x", "Enter");
  assert.deepEqual(await drained(line), []);
  await line.land();
  assert.deepEqual([line.input.value, line.label()], ["j", "VIM [I]"], "the late chunk starts nothing");
});

test("a line that ends while a put reads its register drops the keys after it", async (t) => {
  const line = await open_line(t, { registers: { '"': { text: "XY", linewise: false } }, slow_registers: true });
  line.press(..."ab", "Escape", "p", "x", "x");
  assert.deepEqual(await drained(line), []);
});

test("keys after a put wait for its register, and Escape among them keeps its place", async (t) => {
  const line = await open_line(t, { registers: { '"': { text: "XY", linewise: false } }, slow_registers: true });
  line.press(..."ab", "Escape", "p", "x", "Escape");
  await settle();
  assert.deepEqual([line.input.value, line.is_closed()], ["ab", false]);
  line.answer_registers();
  await until(line.is_closed, "the held Escape to close the line");
  assert.equal(line.input.value, "abX");
});

test("a yank reaches the register store and p puts it back", async (t) => {
  const line = await open_line(t);
  line.press(..."one two", "Escape", '"', "a", "y", "i", "w");
  await until(() => line.sent.some(({ type }) => type === "register_yank"), "the yank");
  assert.deepEqual(line.sent.find(({ type }) => type === "register_yank"), { type: "register_yank", name: "a", text: "two", linewise: false });
  line.press("0", "P");
  await until(() => line.input.value === "twoone two", "the put");
});

test('a yank into + and a yank into * both name + in the message, so the store writes the clipboard', async (t) => {
  const line = await open_line(t);
  line.press(..."one two", "Escape", '"', "+", "y", "i", "w");
  await until(() => line.sent.some(({ type }) => type === "register_yank"), "the yank");
  line.press('"', "*", "y", "y");
  await until(() => line.sent.filter(({ type }) => type === "register_yank").length === 2, "the second yank");
  assert.deepEqual(
    line.sent.filter(({ type }) => type === "register_yank"),
    [
      { type: "register_yank", name: "+", text: "two", linewise: false },
      { type: "register_yank", name: "+", text: "one two", linewise: true },
    ],
  );
  assert.equal(line.sent.some((message) => message.type === "register_read" && message.name === "*"), false);
});

test("keys typed while the clipboard is read stay queued and land in order after the put", async (t) => {
  const line = await open_line(t, { registers: { "+": { text: "XY", linewise: false } }, slow_registers: true });
  line.press(..."ab", "Escape", '"', "*", "p", "x", "0", "x");
  await settle();
  assert.equal(line.input.value, "ab", "nothing ran before the clipboard answered");
  assert.deepEqual(line.sent.filter(({ type }) => type === "register_read").map(({ name }) => name), ["+"], "* is read as +");
  line.answer_registers();
  await until(() => line.input.value === "bX", "the put and both deletes to land in order");
});

test("a clipboard owner that never answers releases the keys at the limit, and the put does nothing", async (t) => {
  const line = await open_line(t, { registers: { "+": { text: "XY", linewise: false } }, slow_registers: true });
  line.press(..."ab", "Escape", '"', "+", "p", "x");
  await settle();
  assert.equal(line.input.value, "ab");
  await until(() => line.input.value === "a", "the limit to release the key");
  line.answer_registers();
  await settle();
  assert.equal(line.input.value, "a", "the late answer puts nothing");
});

test("a search line sends each vim edit to the page, and Enter keeps the match", async (t) => {
  const line = await open_line(t, { search: "forward" });
  line.press(..."foo bar", "Escape", "d", "i", "w");
  assert.equal(line.input.value, "foo ");
  line.press("Enter");
  await until(() => line.from_page.some(({ kind }) => kind === "find_commit"), "Enter to commit");
  assert.equal(line.from_page.filter(({ kind }) => kind === "find_text").at(-1)!.text, "foo ");
});

// A tab list in list mode, entered by Tab from VIM [N].
async function tab_list(t: TestContext, setup: Setup = {}) {
  const line = await open_line(t, setup);
  line.press(..."tab a");
  await until(line.has_tab_port, "the tab port");
  line.deliver_tabs("Alpha", "Alpine");
  assert.equal(line.rows(), 2);
  line.press("Escape", "Tab");
  return line;
}

test("Tab starts list mode from VIM [N], where x runs the list verb and no vim edit", async (t) => {
  const line = await tab_list(t);
  assert.deepEqual([line.label(), line.prompt(), line.body_classes.has("desertfox-cmdline-list")], ["LIST", "tab: ", true]);
  const before = line.input.value;
  await settle();
  line.press("x");
  await until(() => line.runs().length === 1, "the verb to run");
  assert.deepEqual((line.runs()[0]!.invocations as { id: string }[])[0]!.id, "tab.act");
  assert.equal(line.input.value, before);
});

test("Escape in list mode goes back to VIM [N], where x edits the text and runs no verb", async (t) => {
  const line = await tab_list(t);
  await settle();
  line.press("Escape");
  assert.deepEqual([line.label(), line.body_classes.has("desertfox-cmdline-list")], ["VIM [N]", false]);
  const before = line.input.value;
  line.press("x");
  await settle();
  assert.deepEqual([line.input.value, line.runs().length], [before.slice(0, -1), 0]);
});

test("Tab from typing starts list mode with the label LIST, Escape goes to VIM [N] and i to typing", async (t) => {
  const line = await open_line(t, { chunk: "waits" });
  line.press(..."tab a");
  await until(line.has_tab_port, "the tab port");
  line.deliver_tabs("Alpha", "Alpine");
  line.press("Tab");
  assert.equal(line.label(), "LIST", "before the chunk is in");
  await line.land();
  assert.equal(line.label(), "LIST");
  line.press("Escape");
  assert.deepEqual([line.label(), line.body_classes.has("desertfox-cmdline-list")], ["VIM [N]", false]);
  line.press("Tab", "i");
  assert.equal(line.label(), "VIM [I]");
});

test("Escape in list mode clears the marks before it goes to VIM [N]", async (t) => {
  const line = await tab_list(t);
  await settle();
  line.press(" ", "Escape");
  assert.deepEqual([line.label(), line.body_classes.has("desertfox-cmdline-list")], ["LIST", true]);
  line.press("Escape");
  assert.equal(line.label(), "VIM [N]");
});

test("text typed after i in list mode is one insert: Escape steps left, . types it again and u takes it back", async (t) => {
  const line = await tab_list(t);
  await settle();
  const before = line.input.value;
  line.press("i", "z", "y", "Escape");
  assert.deepEqual([line.input.value, caret(line), line.label()], [`${before}zy`, before.length + 1, "VIM [N]"]);
  line.press(".");
  assert.equal(line.input.value, `${before}zyzy`);
  line.press("u");
  assert.equal(line.input.value, `${before}zy`);
  line.press("u");
  assert.equal(line.input.value, before);
});

test("i in list mode types again, and Escape then returns to VIM [N] with the setting off too", async (t) => {
  const line = await open_line(t, { on_escape: false });
  line.press(..."tab a");
  await until(line.has_tab_port, "the tab port");
  line.deliver_tabs("Alpha", "Alpine");
  line.press("A-n");
  await until(() => line.label() === "VIM [N]", "the chunk to land");
  line.press("Tab", "i");
  assert.equal(line.label(), "VIM [I]");
  const before = line.input.value;
  line.press("x");
  assert.equal(line.input.value, `${before}x`);
  line.press("Escape");
  assert.equal(line.label(), "VIM [N]");
});

test("a list verb still held for its chunk is dropped by Escape and never reaches vim mode", async (t) => {
  const line = await tab_list(t, { list_chunk: "waits" });
  const before = line.input.value;
  line.press("x", "Escape");
  await settle(1100);
  assert.deepEqual([line.input.value, line.label(), line.runs().length], [before, "VIM [N]", 0]);
});

test("Escape cancels a Tab and a verb that wait for the rows, and enters the mode", async (t) => {
  const line = await open_line(t);
  line.press(..."tab a", "Tab", "x", "Escape");
  assert.equal(line.label(), "VIM [N]");
  line.deliver_tabs("Alpha", "Alpine");
  await settle();
  assert.deepEqual([line.input.value, line.body_classes.has("desertfox-cmdline-list"), line.runs().length], ["tab a", false, 0]);
});

test("typed text that has no key is stopped in VIM [N] and lands while the line types", async (t) => {
  const line = await open_line(t);
  line.press("a", "Escape");
  // The page adds its listeners to the input once the chunk is in.
  const typed = (inputType: string) => {
    let stopped = false;
    line.before_input({ isTrusted: true, inputType, preventDefault: () => void (stopped = true) });
    return stopped;
  };
  assert.deepEqual([typed("insertText"), typed("insertFromPaste")], [true, false]);
  line.press("i");
  assert.equal(typed("insertText"), false);
});

test("the panel over a locked page enters vim mode on Escape and closes on the second one, as a line of a tab does", async (t) => {
  const line = await open_line(t, { panel: true });
  assert.equal(line.label(), "VIM [I]");
  line.press("o", "n", "e", "Escape");
  assert.deepEqual([line.label(), line.was_window_closed()], ["VIM [N]", false]);
  line.press("Escape");
  await until(line.was_window_closed, "the second Escape to close the panel");
});

test("the panel with the setting off closes on Escape, and Alt+N still enters the mode, whose Escape then closes it", async (t) => {
  const plain = await open_line(t, { panel: true, on_escape: false });
  assert.equal(plain.label(), "");
  plain.press("Escape", "Escape");
  await until(plain.was_window_closed, "Escape to close the panel (the first only closes the list)");
  const line = await open_line(t, { panel: true, on_escape: false });
  line.press(..."ab", "A-n");
  await until(() => line.label() === "VIM [N]", "the chunk to land");
  assert.deepEqual([line.note(), line.was_window_closed()], ["", false]);
  line.press("A", "c", "Escape", "Escape");
  await until(line.was_window_closed, "Escape from VIM [N] to close the panel");
  assert.equal(line.input.value, "abc");
});

test("vim keys edit the panel's line and a yank and a put reach the register store with no tab on the sender", async (t) => {
  const line = await open_line(t, { panel: true, registers: { '"': { text: "word", linewise: false } } });
  line.press(..."one two", "Escape", "0", "d", "w");
  assert.equal(line.input.value, "two");
  await until(() => line.sent.some(({ type }) => type === "register_yank"), "the delete to reach a register");
  line.press("p");
  await until(() => line.input.value !== "two", "the put");
  assert.ok(line.sent.some(({ type }) => type === "register_read"));
});

test("the panel of a module that cannot keep Escape says so on Alt+N, never enters the mode and closes on Escape", async (t) => {
  const line = await open_line(t, { panel: true, no_vim: NEEDS_MODULE });
  assert.equal(line.label(), "");
  line.press("j", "A-n");
  assert.deepEqual([line.note(), line.vim_tags], [NEEDS_MODULE, []]);
  line.press("b");
  assert.equal(line.input.value, "jb", "the line goes on typing");
  line.press("Escape", "Escape");
  await until(line.was_window_closed, "Escape to close the panel");
});

test("a find line that Escape ends gives its own note on Alt+N and loads no vim chunk", async (t) => {
  const line = await open_line(t, { panel: true, no_vim: NO_FIND });
  line.press("A-n");
  assert.deepEqual([line.note(), line.vim_tags], [NO_FIND, []]);
  line.press("Escape", "Escape");
  await until(line.was_window_closed, "Escape to close the panel");
});

test("the panel's page titles itself once its line started, and closes its window when the background refuses to open it", async (t) => {
  const line = await open_line(t, { panel: true });
  assert.equal((globalThis as unknown as { document: { title: string } }).document.title, "1", "the signal the module waits for before it lets Escape through");
  assert.equal(line.was_window_closed(), false);
  const refused = await open_line(t, { panel: true, panel_rejects: true });
  await until(refused.was_window_closed, "the page to close its window");
  assert.notEqual((globalThis as unknown as { document: { title?: string } }).document.title, "1", "a page that never started never gives the signal");
});
