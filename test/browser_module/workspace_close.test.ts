// The workspace close move: on SSWindowClosing a window hands the tabs DesertFox hid to the window used last of its privacy, and they are hidden again at once.
import assert from "node:assert/strict";
import { test } from "node:test";
import { create_firefox, source_of } from "./fake_firefox.ts";

const CLOSE_FILE = "desertfox-workspace-close.js";
const DESERTFOX = "desertfox@uhs-robert";
const QUIT_GRANTED = "quit-application-granted";

type FakeGroup = { id: string; tabs: FakeTab[] };
// `values` holds the tab's other sessions values, such as DesertFox's workspace id.
type FakeTab = { name: string; hidden: boolean; pinned: boolean; closing: boolean; hidden_by: string | undefined; values: Record<string, string>; group: FakeGroup | null };
type TabSpec = Partial<Omit<FakeTab, "group">> & { name: string; group?: string };
const WORKSPACE_KEY = "extension:desertfox@uhs-robert:workspace";
// What the target search and the source lookup read of every window the fixture made.
type BrowserWindow = { tabs: FakeTab[]; window: ReturnType<ReturnType<typeof create_firefox>["make_window"]> };

// What tabbrowser does with a tab or group it adopts: SessionStore moves the old tab's values (hiddenBy too) to the new tab first, then
// the swap runs. The new tab arrives shown. A lazy tab's swap restores the new tab from the old tab's emptied state, hidden flag included,
// and a refused swap removes the new tab with the values.
function make_browser_window(firefox: ReturnType<typeof create_firefox>, specs: TabSpec[], { private_window = false } = {}) {
  const window = firefox.make_window({ private_window });
  const tabs: FakeTab[] = [];
  const groups = new Map<string, FakeGroup>();
  const calls: string[] = [];
  const new_tab = (from: FakeTab): FakeTab => {
    const moved = { name: from.name, hidden: false, pinned: false, closing: false, hidden_by: from.hidden_by, values: from.values, group: null };
    from.hidden_by = undefined;
    from.values = {};
    return moved;
  };
  const take_from_source = (tab: FakeTab) => {
    for (const other of all_windows) {
      const at = other.tabs.indexOf(tab);
      if (at >= 0) other.tabs.splice(at, 1);
    }
    if (tab.group) tab.group.tabs.splice(tab.group.tabs.indexOf(tab), 1);
  };
  const browser = {
    window,
    tabs,
    calls,
    fail_adopt: new Set<string>(),
    fail_hide: new Set<string>(),
    adopt_returns_null: new Set<string>(),
    lazy: new Set<string>(),
    // Another script opens a tab in this window while an adopt runs.
    opens_during_adopt: false,
    names: () => tabs.map((tab) => `${tab.name}${tab.hidden ? " hidden" : ""}${tab.group ? ` in ${tab.group.id}` : ""}`),
  };
  const adopt_one = (tab: FakeTab) => {
    if (browser.fail_adopt.has(tab.name)) throw new Error(`adopt ${tab.name} failed`);
    const moved = new_tab(tab);
    if (browser.adopt_returns_null.has(tab.name)) return null;
    if (browser.lazy.has(tab.name)) Object.assign(moved, { hidden: tab.hidden, hidden_by: undefined, values: {} });
    take_from_source(tab);
    if (browser.opens_during_adopt) tabs.push({ name: "stray", hidden: false, pinned: false, closing: false, hidden_by: undefined, values: {}, group: null });
    tabs.push(moved);
    return moved;
  };
  Object.assign(window.win, { toolbar: { visible: true } });
  Object.assign(window.win.document.documentElement, { hasAttribute: () => false });
  Object.assign(window.win.gBrowser, {
    tabs,
    tabContainer: { ...window.win.gBrowser.tabContainer, dragAndDropElements: tabs },
    adoptTab(tab: FakeTab, options: { tabIndex: number }) {
      calls.push(`adoptTab ${tab.name} at ${options.tabIndex}`);
      return adopt_one(tab);
    },
    adoptTabGroup(group: FakeGroup, options: { elementIndex: number }) {
      calls.push(`adoptTabGroup ${group.id} at ${options.elementIndex}`);
      // As in tabbrowser, the group forms only once every tab has moved.
      const moved = [...group.tabs].map((member) => adopt_one(member)!);
      const adopted: FakeGroup = { id: group.id, tabs: moved };
      for (const tab of moved) tab.group = adopted;
      return adopted;
    },
    hideTab(tab: FakeTab, source: string) {
      calls.push(`hideTab ${tab.name} by ${source}`);
      if (browser.fail_hide.has(tab.name)) throw new Error(`hide ${tab.name} failed`);
      if (tab.hidden || tab.pinned) return;
      tab.hidden = true;
      tab.hidden_by = source;
    },
  });
  for (const spec of specs) {
    const tab: FakeTab = { hidden: false, pinned: false, closing: false, hidden_by: undefined, values: {}, ...spec, group: null };
    if (spec.group !== undefined) {
      const group = groups.get(spec.group) ?? { id: spec.group, tabs: [] };
      groups.set(spec.group, group);
      group.tabs.push(tab);
      tab.group = group;
    }
    tabs.push(tab);
  }
  all_windows.push(browser);
  return browser;
}
let all_windows: BrowserWindow[] = [];

const hidden_here = (name: string, extra: TabSpec = { name }) => ({ hidden: true, hidden_by: DESERTFOX, values: { [WORKSPACE_KEY]: `"w-${name}"` }, ...extra, name });
// SessionStore's tab values as the module reads them: "" for a missing one, and the state's extData.
const fake_session_store = () => ({
  getCustomTabValue: (tab: FakeTab, key: string) => (key === "hiddenBy" ? tab.hidden_by : tab.values[key]) ?? "",
  setCustomTabValue: (tab: FakeTab, key: string, value: string) => void (key === "hiddenBy" ? (tab.hidden_by = value) : (tab.values[key] = value)),
  getTabState: (tab: FakeTab) => JSON.stringify({ entries: [], extData: { ...tab.values, ...(tab.hidden_by === undefined ? {} : { hiddenBy: tab.hidden_by }) } }),
});

function fixture({ pref = true as boolean | null, closing = [] as TabSpec[], others = [[{ name: "b0" }]] as TabSpec[][], closing_private = false, others_private = [] as boolean[] } = {}) {
  all_windows = [];
  const firefox = create_firefox({ pref, extra_files: { [CLOSE_FILE]: source_of(CLOSE_FILE) } });
  const obs = firefox.Services.obs as { addObserver(observer: () => void, topic: string): void; removeObserver(observer: () => void, topic: string): void };
  const quit_observers = new Set<() => void>();
  const add_observer = obs.addObserver.bind(obs);
  const remove_observer = obs.removeObserver.bind(obs);
  obs.addObserver = (observer, topic) => (topic === QUIT_GRANTED && quit_observers.add(observer), add_observer(observer, topic));
  obs.removeObserver = (observer, topic) => (topic === QUIT_GRANTED && quit_observers.delete(observer), remove_observer(observer, topic));
  const run_state = { isQuitting: false };
  const closing_window = make_browser_window(firefox, [{ name: "a0" }, ...closing], { private_window: closing_private });
  const other_windows = others.map((specs, at) => make_browser_window(firefox, specs, { private_window: others_private[at] === true }));
  // The window focused last comes first, and the closing window had the focus.
  const ordered = () => all_windows.map((each) => each.window.win);
  firefox.module_exports = {
    SessionStore: fake_session_store(),
    RunState: run_state,
    BrowserWindowTracker: {
      get orderedWindows() {
        return ordered();
      },
    },
  };
  firefox.start_extension({ private_access: true });
  for (const each of all_windows) each.window.load();
  const close = () => closing_window.window.fire("SSWindowClosing");
  return { firefox, closing_window, other_windows, run_state, quit_observers, close };
}

test("the hidden loose tabs move to the window used last and are hidden there again, in the same call", () => {
  const { closing_window, other_windows, close, firefox } = fixture({ closing: [hidden_here("a1"), hidden_here("a2")] });
  close();
  assert.deepEqual(closing_window.names(), ["a0"]);
  assert.deepEqual(other_windows[0]!.names(), ["b0", "a1 hidden", "a2 hidden"]);
  assert.deepEqual(other_windows[0]!.calls, ["adoptTab a1 at 1", "hideTab a1 by desertfox@uhs-robert", "adoptTab a2 at 2", "hideTab a2 by desertfox@uhs-robert"]);
  assert.deepEqual(firefox.errors, []);
});

test("with the pref off nothing moves", () => {
  for (const pref of [false, null]) {
    const { closing_window, other_windows, close } = fixture({ pref, closing: [hidden_here("a1")] });
    close();
    assert.deepEqual(closing_window.names(), ["a0", "a1 hidden"]);
    assert.deepEqual(other_windows[0]!.calls, []);
  }
});

test("once the core has turned itself off nothing moves", () => {
  const { firefox, closing_window, close } = fixture({ closing: [hidden_here("a1")] });
  (firefox.Services as Record<string, unknown>).desertfox_browser_module = "off";
  close();
  assert.deepEqual(closing_window.names(), ["a0", "a1 hidden"]);
});

test("on quit nothing moves, by SessionStore's run state or by the quit observer", () => {
  const by_state = fixture({ closing: [hidden_here("a1")] });
  by_state.run_state.isQuitting = true;
  by_state.close();
  assert.deepEqual(by_state.closing_window.names(), ["a0", "a1 hidden"]);
  assert.deepEqual(by_state.other_windows[0]!.calls, []);

  const by_observer = fixture({ closing: [hidden_here("a1")] });
  assert.equal(by_observer.quit_observers.size, 2);
  for (const observer of by_observer.quit_observers) observer();
  by_observer.close();
  assert.deepEqual(by_observer.closing_window.names(), ["a0", "a1 hidden"]);
  assert.deepEqual(by_observer.other_windows[0]!.calls, []);
});

test("the last window keeps its hidden tabs for session restore", () => {
  const { closing_window, close, firefox } = fixture({ closing: [hidden_here("a1")], others: [] });
  close();
  assert.deepEqual(closing_window.names(), ["a0", "a1 hidden"]);
  assert.deepEqual(firefox.errors, []);
});

test("a private window's tabs never move to a normal window, and the reverse", () => {
  const private_closing = fixture({ closing: [hidden_here("a1")], closing_private: true });
  private_closing.close();
  assert.deepEqual(private_closing.closing_window.names(), ["a0", "a1 hidden"]);

  const normal_closing = fixture({ closing: [hidden_here("a1")], others_private: [true] });
  normal_closing.close();
  assert.deepEqual(normal_closing.closing_window.names(), ["a0", "a1 hidden"]);

  const private_pair = fixture({ closing: [hidden_here("a1")], closing_private: true, others_private: [true] });
  private_pair.close();
  assert.deepEqual(private_pair.other_windows[0]!.names(), ["b0", "a1 hidden"]);
});

test("the target skips a window that is closed, closing too, a popup or of the other privacy, and takes the next one used", () => {
  const { other_windows, close } = fixture({ closing: [hidden_here("a1")], others: [[{ name: "b0" }], [{ name: "c0" }], [{ name: "d0" }], [{ name: "e0" }]], others_private: [false, false, true, false] });
  other_windows[0]!.window.win.closed = true;
  Object.assign(other_windows[1]!.window.win, { toolbar: { visible: false } });
  close();
  assert.deepEqual(other_windows[3]!.names(), ["e0", "a1 hidden"]);
});

test("of two windows that close at once, the second to close keeps both windows' tabs for its undo entry", () => {
  const { closing_window, other_windows, close } = fixture({ closing: [hidden_here("a1")], others: [[{ name: "b0" }, hidden_here("b1")]] });
  other_windows[0]!.window.fire("SSWindowClosing");
  assert.deepEqual(closing_window.names(), ["a0", "a1 hidden", "b1 hidden"]);
  close();
  assert.deepEqual(closing_window.names(), ["a0", "a1 hidden", "b1 hidden"]);
  assert.deepEqual(other_windows[0]!.calls, []);
});

test("another add-on's hidden tabs, pinned, shown and closing tabs stay", () => {
  const { closing_window, other_windows, close } = fixture({
    closing: [hidden_here("other", { name: "other", hidden_by: "other@example.test" }), { name: "pinned", pinned: true, hidden_by: DESERTFOX }, { name: "shown", hidden_by: DESERTFOX }, hidden_here("closing", { name: "closing", closing: true }), hidden_here("a1")],
  });
  close();
  assert.deepEqual(closing_window.names(), ["a0", "other hidden", "pinned", "shown", "closing hidden"]);
  assert.deepEqual(other_windows[0]!.names(), ["b0", "a1 hidden"]);
});

test("a group whose tabs are all hidden moves whole, and its tabs are hidden again", () => {
  const { closing_window, other_windows, close } = fixture({ closing: [hidden_here("g1", { name: "g1", group: "G" }), hidden_here("g2", { name: "g2", group: "G" }), hidden_here("a3")] });
  close();
  assert.deepEqual(closing_window.names(), ["a0"]);
  assert.deepEqual(other_windows[0]!.names(), ["b0", "g1 hidden in G", "g2 hidden in G", "a3 hidden"]);
  assert.equal(other_windows[0]!.calls[0], "adoptTabGroup G at 1");
});

test("a mixed group stays with its shown tab, and its hidden tab moves loose", () => {
  const { closing_window, other_windows, close } = fixture({ closing: [{ name: "m1", group: "M" }, hidden_here("m2", { name: "m2", group: "M" })] });
  close();
  assert.deepEqual(closing_window.names(), ["a0", "m1 in M"]);
  assert.deepEqual(other_windows[0]!.names(), ["b0", "m2 hidden"]);
  assert.deepEqual(other_windows[0]!.calls, ["adoptTab m2 at 1", "hideTab m2 by desertfox@uhs-robert"]);
});

test("a group that another add-on's hidden tab shares stays, and only DesertFox's tab moves", () => {
  const { closing_window, other_windows, close } = fixture({ closing: [hidden_here("o1", { name: "o1", group: "G", hidden_by: "other@example.test" }), hidden_here("g2", { name: "g2", group: "G" })] });
  close();
  assert.deepEqual(closing_window.names(), ["a0", "o1 hidden in G"]);
  assert.deepEqual(other_windows[0]!.names(), ["b0", "g2 hidden"]);
});

test("a refused tab is logged and stays to close with the window, and the move stops there", () => {
  const { closing_window, other_windows, close, firefox } = fixture({ closing: [hidden_here("a1"), hidden_here("a2"), hidden_here("a3")] });
  other_windows[0]!.adopt_returns_null.add("a2");
  close();
  assert.deepEqual(closing_window.names(), ["a0", "a2 hidden", "a3 hidden"]);
  assert.deepEqual(other_windows[0]!.names(), ["b0", "a1 hidden"]);
  assert.deepEqual(other_windows[0]!.calls.filter((call) => call.startsWith("adopt")), ["adoptTab a1 at 1", "adoptTab a2 at 2"]);
  assert.deepEqual(firefox.errors, ["DesertFox workspace close: Firefox refused to move a tab", "DesertFox workspace close: stopped: Firefox moves no tab out of this window, so its hidden tabs stay with it"]);
  // The refused swap took the values with the blank tab, so the move puts them back for the window's undo entry.
  const refused = closing_window.tabs.find((tab) => tab.name === "a2")!;
  assert.equal(refused.hidden_by, DESERTFOX);
  assert.deepEqual(refused.values, { [WORKSPACE_KEY]: '"w-a2"' });
});

test("a lazy tab that loses its values in the swap gets them back in the target and stays hidden", () => {
  const { other_windows, close, firefox } = fixture({ closing: [hidden_here("a1"), hidden_here("g1", { name: "g1", group: "G" }), hidden_here("g2", { name: "g2", group: "G" })] });
  for (const name of ["a1", "g1", "g2"]) other_windows[0]!.lazy.add(name);
  close();
  assert.deepEqual(other_windows[0]!.names(), ["b0", "g1 hidden in G", "g2 hidden in G", "a1 hidden"]);
  for (const tab of other_windows[0]!.tabs.slice(1)) {
    assert.equal(tab.hidden_by, DESERTFOX, tab.name);
    assert.deepEqual(tab.values, { [WORKSPACE_KEY]: `"w-${tab.name}"` }, tab.name);
  }
  assert.deepEqual(firefox.errors, []);
});

test("a hide that throws is logged and the next tab is still hidden", () => {
  const { other_windows, close, firefox } = fixture({ closing: [hidden_here("a1"), hidden_here("a2")] });
  other_windows[0]!.fail_hide.add("a1");
  close();
  assert.deepEqual(other_windows[0]!.names(), ["b0", "a1", "a2 hidden"]);
  assert.match(firefox.errors.join("\n"), /could not hide a moved tab: Error: hide a1 failed/);
});

test("a group adopt that throws halfway still hides the tabs it moved", () => {
  const { closing_window, other_windows, close, firefox } = fixture({ closing: [hidden_here("g1", { name: "g1", group: "G" }), hidden_here("g2", { name: "g2", group: "G" })] });
  other_windows[0]!.fail_adopt.add("g2");
  close();
  assert.deepEqual(closing_window.names(), ["a0", "g2 hidden in G"]);
  assert.deepEqual(other_windows[0]!.names(), ["b0", "g1 hidden"]);
  assert.match(firefox.errors.join("\n"), /could not move a tab group/);
});

test("a tab value that cannot be read leaves that tab and moves the rest", () => {
  const { firefox, other_windows, close, closing_window } = fixture({ closing: [hidden_here("bad"), hidden_here("a1")] });
  (firefox.module_exports.SessionStore as { getCustomTabValue: (tab: FakeTab, key: string) => unknown }).getCustomTabValue = (tab, key) => {
    if (tab.name === "bad") throw new Error("no value");
    return (key === "hiddenBy" ? tab.hidden_by : tab.values[key]) ?? "";
  };
  close();
  assert.deepEqual(closing_window.names(), ["a0", "bad hidden"]);
  assert.deepEqual(other_windows[0]!.names(), ["b0", "a1 hidden"]);
});

test("unload removes the close listener and the quit observer", () => {
  const { closing_window, quit_observers } = fixture({ closing: [hidden_here("a1")] });
  assert.equal(closing_window.window.listener_count("SSWindowClosing"), 1);
  closing_window.window.close();
  assert.equal(closing_window.window.listener_count("SSWindowClosing"), 0);
  assert.equal(quit_observers.size, 1);
  closing_window.window.close();
  assert.equal(quit_observers.size, 1);
});

test("a start that fails adds no close listener and logs", () => {
  all_windows = [];
  const firefox = create_firefox({ extra_files: { [CLOSE_FILE]: source_of(CLOSE_FILE) } });
  const browser = make_browser_window(firefox, [{ name: "a0" }]);
  const obs = firefox.Services.obs as { addObserver(observer: unknown, topic: string): void; removeObserver(observer: unknown, topic: string): void };
  const add_observer = obs.addObserver.bind(obs);
  let removed = 0;
  obs.addObserver = (observer, topic) => {
    if (topic === QUIT_GRANTED) throw new Error("no observer");
    add_observer(observer, topic);
  };
  obs.removeObserver = (_observer, topic) => void (topic === QUIT_GRANTED && removed++);
  firefox.start_extension({ private_access: true });
  browser.window.load();
  assert.equal(removed, 0);
  assert.equal(browser.window.listener_count("SSWindowClosing"), 0);
  assert.match(firefox.errors.join("\n"), /DesertFox workspace close: did not start: Error: no observer/);
});

test("an adopt that throws before any tab moves is logged and ends the move, and the tab keeps its values", () => {
  const { closing_window, other_windows, close, firefox } = fixture({ closing: [hidden_here("a1"), hidden_here("a2")] });
  other_windows[0]!.fail_adopt.add("a1");
  close();
  assert.deepEqual(closing_window.names(), ["a0", "a1 hidden", "a2 hidden"]);
  assert.deepEqual(closing_window.tabs[1]!.values, { [WORKSPACE_KEY]: '"w-a1"' });
  assert.match(firefox.errors.join("\n"), /could not move a tab: Error: adopt a1 failed\n.*stopped/);
});

test("a tab another script opens during the adopt gets no saved values", () => {
  const { other_windows, close } = fixture({ closing: [hidden_here("a1")] });
  other_windows[0]!.lazy.add("a1");
  other_windows[0]!.opens_during_adopt = true;
  close();
  const stray = other_windows[0]!.tabs.find((tab) => tab.name === "stray")!;
  assert.deepEqual(stray.values, {});
  assert.equal(stray.hidden_by, undefined);
});
