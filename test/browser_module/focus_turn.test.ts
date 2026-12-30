// The core's focus turn (`open_focus_turn`, `end_focus_turn`): a command typed in the sidebar that switches the tab gives the focus back to the sidebar. The sidebar and add-on panel sides are in sidebar.test.ts and locked_pages.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../../src/shared/browser_module_protocol.ts";
import { create_firefox, key_event } from "./fake_firefox.ts";

const SWITCH_DONE_MS = 5000;
const settle = () => new Promise((resolve) => setImmediate(resolve));

type Element = { localName: string; name: string; isConnected: boolean; focused: number; focus(): void; ownerDocument?: unknown };
type TurnOptions = { place: unknown; owns(element: unknown): boolean; opened_tabs_keep_focus?: boolean; event?: unknown };
type Core = { open_focus_turn(win: unknown, options: TurnOptions): () => void; end_focus_turn(win: unknown): void; shut_down(): void };

function turn_env() {
  const firefox = create_firefox({ pref: true });
  firefox.start_extension();
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} });
  const window = firefox.make_window();
  window.load();
  const [first, second, third] = [window.add_tab(), window.add_tab(), window.add_tab()] as const;
  window.select(first.tab);
  const holder: { focusedElement: unknown } = { focusedElement: undefined };
  Object.assign(window.win.document, { commandDispatcher: holder });
  const focus_service = (firefox.Services as { focus: { activeWindow: unknown } }).focus;
  focus_service.activeWindow = window.win;
  const core = firefox.Services.desertfox_browser_module as Core;
  const idle_hooks = window.hook_count();
  const idle_timers = firefox.timer_count();

  // As Firefox moves the focus: the window hears a focus event.
  const set_focus = (element: unknown) => {
    holder.focusedElement = element;
    window.fire("focus", element);
  };
  const make_row = (name: string): Element => {
    const row: Element = { localName: "row", name, isConnected: true, focused: 0, focus: () => ((row.focused += 1), set_focus(row)) };
    return row;
  };
  const row = make_row("row");
  const next_row = make_row("next row");
  const rows: unknown[] = [row, next_row];
  const owns = (element: unknown) => rows.includes(element);
  set_focus(row);
  const open = (more: Partial<TurnOptions> = {}) => core.open_focus_turn(window.win, { place: "list", owns, ...more });
  const select = (to: { tab: { browser: unknown } }) => {
    window.select(to.tab);
    window.fire("TabSelect");
  };
  const switch_done = () => window.fire("TabSwitchDone");
  const press = (key: string, patch = {}) => window.press(key_event(key, { target: holder.focusedElement, ...patch }));
  const focused = () => holder.focusedElement;
  const leaves_nothing = (what: string) => {
    assert.equal(window.hook_count(), idle_hooks, `${what} left a listener`);
    assert.equal(firefox.timer_count(), idle_timers, `${what} left a timer`);
  };
  return { firefox, window, core, first, second, third, row, next_row, rows, owns, open, select, switch_done, set_focus, press, focused, focus_service, leaves_nothing, idle_hooks };
}
type Env = ReturnType<typeof turn_env>;

test("a page that gets the focus before TabSelect gives it back, and a turn that did its work leaves nothing behind", async () => {
  const env = turn_env();
  const close = env.open();
  env.set_focus(env.second.browser);
  env.select(env.second);
  await settle();
  assert.equal(env.focused(), env.row);
  close();
  env.leaves_nothing("a finished turn");
});

test("the answer can come before or after the page gets the focus, and the focus goes back at once in both", async () => {
  for (const answer of ["before", "after"]) {
    const env = turn_env();
    const close = env.open();
    env.select(env.second);
    if (answer === "before") close();
    env.set_focus(env.second.browser);
    await settle();
    assert.equal(env.focused(), env.row, answer);
    if (answer === "after") close();
    env.leaves_nothing(`an answer ${answer} the page focus`);
  }
});

test("an element inside a page of the parent process is that page, so the focus goes back before TabSwitchDone", async () => {
  const env = turn_env();
  env.open();
  env.select(env.second);
  env.set_focus({ localName: "input", ownerDocument: { defaultView: { browsingContext: { top: { embedderElement: env.second.browser } } } } });
  await settle();
  assert.equal(env.focused(), env.row);
});

test("a command that switches no tab leaves nothing behind, and closing it again does nothing", () => {
  const env = turn_env();
  const [close, close_other] = [env.open(), env.open()];
  close();
  close();
  assert.ok(env.window.hook_count() > env.idle_hooks, "a second close ended the other command's turn");
  close_other();
  env.leaves_nothing("two answered commands");
});

test("an answer after its turn ended does not touch the turn that came next", async () => {
  const env = turn_env();
  const late = env.open();
  env.core.end_focus_turn(env.window.win);
  env.leaves_nothing("an ended turn");
  const close = env.open();
  late();
  env.select(env.second);
  env.set_focus(env.second.browser);
  await settle();
  assert.equal(env.focused(), env.row);
  close();
  env.leaves_nothing("the next turn");
});

test("a second switch during the first takes the focus back from the second page only, and starts the time again", async () => {
  const env = turn_env();
  env.open()();
  env.open();
  env.select(env.second);
  env.select(env.third);
  assert.deepEqual(env.firefox.timer_delays().filter((delay) => delay === SWITCH_DONE_MS), [SWITCH_DONE_MS], "one timer, set again");
  env.set_focus(env.second.browser);
  await settle();
  assert.equal(env.focused(), env.second.browser, "a page that is no longer selected");
  env.set_focus(env.third.browser);
  await settle();
  assert.equal(env.focused(), env.row);
});

test("when the armed tab closes, the focus goes back from the tab Firefox selects next", async () => {
  const env = turn_env();
  env.open();
  env.select(env.second);
  env.window.fire("TabClose", env.second.tab);
  env.select(env.first);
  env.set_focus(env.first.browser);
  await settle();
  assert.equal(env.focused(), env.row);
});

test("a focus move inside the place changes where the focus goes back to", async () => {
  const env = turn_env();
  env.open();
  env.select(env.second);
  env.set_focus(env.next_row);
  env.set_focus(env.second.browser);
  await settle();
  assert.equal(env.focused(), env.next_row);
  assert.equal(env.row.focused, 0);
});

test("the user's own move, the window's end, a new hello, the shutdown and the time bound end the turn before and during a switch", async () => {
  const ends: Record<string, (env: Env) => void> = {
    "a click": ({ window }) => window.fire_root("mousedown"),
    "a pen or touch press": ({ window }) => window.fire_root("pointerdown"),
    "a chord": ({ press }) => void press("l", { ctrlKey: true }),
    "a named key": ({ press }) => void press("Escape"),
    "text typed elsewhere": ({ press }) => void press("a", { target: { localName: "input" } }),
    "the window going to the back": ({ window }) => window.fire("deactivate"),
    "a command that moves the focus": ({ core, window }) => core.end_focus_turn(window.win),
    "a new hello": ({ firefox }) => firefox.ready_again(),
    "the shutdown": ({ core }) => core.shut_down(),
    "the window closing": ({ window }) => window.close(),
  };
  for (const [name, end] of Object.entries(ends)) {
    for (const when of ["before", "during"]) {
      const env = turn_env();
      const close = env.open();
      if (when === "before") end(env);
      env.select(env.second);
      if (when === "during") end(env);
      assert.equal(env.window.listener_count("TabSwitchDone"), 0, `${name}, ${when} the switch, left the turn open`);
      assert.deepEqual(env.firefox.timer_delays().filter((delay) => delay === SWITCH_DONE_MS), [], `${name}, ${when} the switch, left the timer`);
      env.set_focus(env.second.browser);
      env.switch_done();
      await settle();
      assert.equal(env.focused(), env.second.browser, `${name}, ${when} the switch`);
      close();
    }
  }
  const late = turn_env();
  late.open();
  late.select(late.second);
  late.firefox.run_timers();
  late.leaves_nothing("the time bound");
  late.set_focus(late.second.browser);
  late.switch_done();
  await settle();
  assert.equal(late.focused(), late.second.browser, "the time bound");
});

test("a lone modifier, text in the place or the page, the command's own chord and a window blur end nothing", async () => {
  const goes_on: Record<string, (env: Env) => void> = {
    "a Shift": ({ press }) => void press("Shift"),
    "text in the place": ({ press }) => void press("j"),
    "text in the page": ({ press, second }) => void press("J", { target: second.browser }),
    "the window's blur": ({ window }) => window.fire("blur"),
    "an untrusted key": ({ press }) => void press("Escape", { isTrusted: false }),
    "the command's own chord": ({ window, open }) => {
      const event = key_event("n", { ctrlKey: true });
      open({ event })();
      window.press(event);
    },
  };
  for (const [name, happen] of Object.entries(goes_on)) {
    const env = turn_env();
    env.open();
    env.select(env.second);
    happen(env);
    env.set_focus(env.second.browser);
    await settle();
    assert.equal(env.focused(), env.row, name);
  }
});

test("the focus stays where it is with another element focused, the window behind, the module off or the place gone, and TabSwitchDone then ends the turn", async () => {
  const blocks: Record<string, (env: Env) => unknown> = {
    "the address bar": () => ({ localName: "input" }),
    "another window in front": ({ focus_service }) => void (focus_service.activeWindow = {}),
    "the module switched off": ({ firefox }) => firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: false, keys: [], tabs: {} }),
    "a row that is gone": ({ row }) => void (row.isConnected = false),
    "a place that shows something else": ({ rows }) => void rows.splice(0),
  };
  for (const [name, block] of Object.entries(blocks)) {
    const env = turn_env();
    env.open();
    env.select(env.second);
    const now = block(env) ?? env.second.browser;
    env.set_focus(now);
    await settle();
    assert.equal(env.focused(), now, name);
    env.switch_done();
    env.set_focus(env.second.browser);
    env.switch_done();
    assert.equal(env.focused(), env.second.browser, `${name}, after the switch ended`);
    assert.equal(env.row.focused, 0, name);
  }
});

test("a tab the command opened keeps the focus only where the place asks for it", async () => {
  for (const keeps of [true, false]) {
    const env = turn_env();
    env.open({ opened_tabs_keep_focus: keeps });
    env.window.fire("TabOpen", env.second.tab);
    env.select(env.second);
    env.set_focus(env.second.browser);
    await settle();
    assert.equal(env.focused(), keeps ? env.second.browser : env.row, String(keeps));
  }
});

test("a command from another place starts a turn of its own, and one with the focus outside its place starts none", async () => {
  const env = turn_env();
  const close_first = env.open();
  const button = { localName: "button", isConnected: true, focused: 0, focus: () => env.set_focus(button) };
  env.set_focus(button);
  env.open({ place: "buttons", owns: (element) => element === button });
  close_first();
  env.select(env.second);
  env.set_focus(env.second.browser);
  await settle();
  assert.equal(env.focused(), button);
  const outside = turn_env();
  outside.set_focus(outside.first.browser);
  outside.open()();
  outside.open();
  outside.leaves_nothing("a command typed in the page");
});

test("an error in the keeper ends the turn, leaves nothing behind and is logged once", async () => {
  const fails: Record<string, (env: Env) => void> = {
    "the element's focus": ({ row }) => void (row.focus = () => { throw new Error("focus changed"); }),
    "the place check": ({ rows }) => void (rows.includes = () => { throw new Error("focus changed"); }),
  };
  for (const [name, fail] of Object.entries(fails)) {
    const env = turn_env();
    const close = env.open();
    env.select(env.second);
    fail(env);
    env.set_focus(env.second.browser);
    env.switch_done();
    await settle();
    assert.equal(env.focused(), env.second.browser, name);
    env.leaves_nothing(name);
    close();
    assert.equal(env.firefox.errors.filter((line) => line.includes("focus changed")).length, 1, name);
  }
});

test("no turn starts once the module shut down", () => {
  const env = turn_env();
  env.core.shut_down();
  const hooks = env.window.hook_count();
  env.open();
  assert.equal(env.window.hook_count(), hooks);
});
