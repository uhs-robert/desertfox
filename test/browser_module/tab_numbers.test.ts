// The relative tab numbers: what each tab's `.tab-content` carries, when it is redrawn, and that nothing stays behind when the numbers go off.
import assert from "node:assert/strict";
import { test } from "node:test";
import { switch_target, type TabInfo } from "../../src/commands/tab.ts";
import { COMMANDS_FILE, create_firefox, source_of, type FakeExtension } from "./fake_firefox.ts";

const FILE = "desertfox-tab-numbers.js";
const ATTRIBUTE = "desertfox-tab-number";
const TWO_DIGITS = "desertfox-tab-number-two-digits";
const STATE_KEY = "desertfox_browser_module_state";
const EVENTS = ["TabSelect", "TabOpen", "TabClose", "TabMove", "TabPinned", "TabUnpinned", "TabShow", "TabHide", "TabGroupCollapse", "TabGroupExpand", "TabGroupCreate", "TabGroupRemoved", "TabGrouped", "TabUngrouped", "SplitViewCreated", "SplitViewRemoved", "SSTabRestoring"];

type Spec = { hidden?: boolean; closing?: boolean; group?: { id: number; collapsed: boolean } | undefined; firefox_view?: boolean };

function make_tab(spec: Spec = {}) {
  const attributes = new Map<string, string>();
  const writes: string[] = [];
  const content = {
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => void (attributes.set(name, value), writes.push(value)),
    removeAttribute: (name: string) => void (attributes.delete(name), writes.push("")),
  };
  return {
    hidden: false,
    closing: false,
    firefox_view: false,
    group: undefined as Spec["group"],
    ...spec,
    get isOpen(): boolean {
      return !this.closing && !this.firefox_view;
    },
    querySelector: (selector: string) => (selector === ".tab-content" ? content : null),
    number: () => attributes.get(ATTRIBUTE) ?? "",
    two_digits: () => attributes.has(TWO_DIGITS),
    writes,
  };
}
type Tab = ReturnType<typeof make_tab>;

type World = {
  tabs?: Spec[];
  selected?: number;
  pref?: boolean | null;
  private_window?: boolean;
  private_access?: boolean;
  // The state the extension has stored before the window starts, or undefined for none.
  written?: object;
  break?: "sheet" | "tab_listener" | "ready";
  // A feature file that fails as it loads after the numbers started, which turns the whole module off.
  late_failure?: boolean;
};

const state = (patch: object = {}) => ({ v: 1, enabled: true, keys: [], tabs: {}, relative_tab_numbers: true, ...patch });

function world(options: World = {}) {
  const { pref = true, private_window = false, private_access = false } = options;
  // The commands feature takes the keys, as in a real install. The core tells its watchers through that taker.
  const late = { "desertfox-zz-late.js": `(function (scope) { if (!scope.gBrowser) throw new Error("late"); Services.desertfox_browser_module.adopt(Components.stack.filename); })(this);` };
  const firefox = create_firefox({ pref, extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE), [FILE]: source_of(FILE), ...(options.late_failure && late) } });
  const management = new Map<string, Set<(name: string, extension: FakeExtension) => void>>();
  const emit = (event: string, extension = firefox.extension!) => [...(management.get(event) ?? [])].forEach((listener) => listener(event, extension));
  firefox.module_exports = {
    Management: {
      on: (event: string, listener: (name: string, extension: FakeExtension) => void) => {
        if (options.break === "ready" && event === "shutdown") throw new Error("no Management");
        management.set(event, (management.get(event) ?? new Set()).add(listener));
      },
      off: (event: string, listener: (name: string, extension: FakeExtension) => void) => void management.get(event)?.delete(listener),
    },
  };
  const window = firefox.make_window({ private_window });
  const tabs: Tab[] = (options.tabs ?? [{}, {}, {}, {}, {}, {}]).map(make_tab);
  let selected = tabs[options.selected ?? 2]!;
  const listeners = new Map<string, Set<() => void>>();
  const sheets: string[] = [];
  const frames: (() => void)[] = [];
  Object.assign(window.win.windowUtils, {
    USER_SHEET: 1,
    loadSheetUsingURIString: (uri: string) => {
      if (options.break === "sheet") throw new Error("no sheet");
      sheets.push(uri);
    },
    removeSheetUsingURIString: (uri: string) => void sheets.splice(sheets.indexOf(uri), 1),
  });
  Object.assign(window.win, { requestAnimationFrame: (run: () => void) => frames.push(run) });
  Object.defineProperties(window.win.gBrowser, {
    tabs: { get: () => [...tabs] },
    selectedTab: { get: () => selected },
  });
  window.win.gBrowser.tabContainer.addEventListener = (type: string, listener: unknown) => {
    if (options.break === "tab_listener" && type === "TabMove") throw new Error("no listener");
    listeners.set(type, (listeners.get(type) ?? new Set()).add(listener as () => void));
  };
  window.win.gBrowser.tabContainer.removeEventListener = (type: string, listener: unknown) => void listeners.get(type)?.delete(listener as () => void);
  firefox.start_extension({ private_access });
  if (options.written) firefox.write_state(options.written);
  window.load();

  return {
    firefox,
    window,
    tabs,
    sheets,
    frames,
    emit,
    write: (patch: object = {}) => firefox.write_state(state(patch)),
    numbers: () => tabs.map((tab) => tab.number()),
    select(index: number) {
      selected = tabs[index]!;
      this.fire("TabSelect");
    },
    fire: (type: string) => [...(listeners.get(type) ?? [])].forEach((listener) => listener()),
    run_frames: () => frames.splice(0).forEach((run) => run()),
    tab_listener_count: () => [...listeners.values()].reduce((sum, each) => sum + each.size, 0),
    storage_listener_count: () => firefox.extension!.listeners.size,
    // The core listens to the same events, so only the file's own are counted.
    management_listener_count: () => [...management.values()].flatMap((each) => [...each]).filter((listener) => String(listener).includes("refresh_safely")).length,
  };
}

const on = (options: World = {}) => world({ written: state(), ...options });
// Current on the first tab, so the strip also holds numbers of two digits and their mark.
const on_long_strip = () => {
  const w = on({ tabs: Array.from({ length: 12 }, () => ({})), selected: 0 });
  assert.ok(w.tabs[10]!.two_digits());
  return w;
};
const nothing_drawn = (w: ReturnType<typeof world>) => {
  assert.deepEqual(w.numbers(), w.tabs.map(() => ""));
  assert.ok(w.tabs.every((tab) => !tab.two_digits()));
  assert.deepEqual(w.sheets, []);
  assert.equal(w.tab_listener_count(), 0);
};

test("each tab shows its distance from the current one, which shows none", () => {
  const w = on();
  assert.deepEqual(w.numbers(), ["2", "1", "", "1", "2", "3"]);
  assert.equal(w.sheets.length, 1);
  assert.deepEqual(w.firefox.errors, []);
});

test("hidden, collapsed and closing tabs get none and are not counted", () => {
  const collapsed = { id: 1, collapsed: true };
  const w = on({ tabs: [{}, { hidden: true }, {}, {}, { group: collapsed }, { group: collapsed }, { closing: true }, {}], selected: 2 });
  assert.deepEqual(w.numbers(), ["1", "", "", "1", "", "", "", "2"]);
});

test("a current tab in a collapsed group counts from its place", () => {
  const group = { id: 1, collapsed: true };
  const w = on({ tabs: [{}, { group }, { group }, { group }, {}], selected: 2 });
  assert.deepEqual(w.numbers(), ["1", "", "", "", "1"]);
});

test("no tab shows a number while Firefox View is selected", () => {
  const w = on({ tabs: [{ firefox_view: true, hidden: true }, {}, {}], selected: 0 });
  assert.deepEqual(w.numbers(), ["", "", ""]);
});

test("a number past 99 is left out", () => {
  const w = on({ tabs: Array.from({ length: 102 }, () => ({})), selected: 0 });
  assert.equal(w.tabs[99]!.number(), "99");
  assert.equal(w.tabs[100]!.number(), "");
});

test("only a number of two digits is marked, and the mark follows the tab across 9 and 10 both ways", () => {
  const w = on({ tabs: Array.from({ length: 12 }, () => ({})), selected: 0 });
  const marked = () => w.tabs.map((tab) => tab.two_digits());
  const from_ten_up = () => w.tabs.map((tab) => Number(tab.number()) >= 10);
  assert.deepEqual([w.tabs[9]!.number(), w.tabs[9]!.two_digits(), w.tabs[10]!.number(), w.tabs[10]!.two_digits()], ["9", false, "10", true]);
  for (const [current, tenth] of [[1, "9"], [0, "10"], [11, "1"], [0, "10"]] as const) {
    w.select(current);
    w.run_frames();
    assert.equal(w.tabs[10]!.number(), tenth);
    assert.deepEqual(marked(), from_ten_up(), `current ${current}`);
  }
});

test("the numbers are the counts that reach each tab by the web page rule of J and K", () => {
  let seed = 7;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  for (let run = 0; run < 300; run++) {
    const collapsed_group = { id: 1, collapsed: true };
    const open_group = { id: 2, collapsed: false };
    const specs: Spec[] = Array.from({ length: 2 + random(9) }, () => ({ hidden: random(5) === 0, group: [undefined, undefined, collapsed_group, open_group][random(4)] }));
    const selected = random(specs.length);
    specs[selected]!.hidden = false;
    const w = on({ tabs: specs, selected });
    const infos = specs.map((spec, index) => ({ id: index, index, active: index === selected, hidden: spec.hidden === true, group_id: spec.group?.id ?? -1 }) as TabInfo);
    const reached = new Map<number, number>();
    for (const direction of [1, -1]) {
      for (let count = 1; count < specs.length; count++) {
        const target = switch_target(infos, infos[selected]!, new Set([collapsed_group.id]), direction * count);
        // A count that wraps past an end lands on the other side, which the strip never numbers.
        if (target && (target.index - selected) * direction > 0 && !reached.has(target.index)) reached.set(target.index, count);
      }
    }
    assert.deepEqual(w.numbers(), specs.map((_, index) => String(reached.get(index) ?? "")), `${JSON.stringify(specs)} at ${selected}`);
  }
});

test("every tab event that moves a number asks for a redraw", () => {
  for (const type of EVENTS) {
    const w = on();
    w.tabs[0]!.hidden = true;
    w.fire(type);
    w.run_frames();
    assert.deepEqual(w.numbers(), ["", "1", "", "1", "2", "3"], type);
  }
});

test("a burst of events draws once, and writes only the numbers that changed", () => {
  const w = on();
  for (const tab of w.tabs) tab.writes.length = 0;
  w.select(3);
  for (const type of EVENTS) w.fire(type);
  assert.equal(w.frames.length, 1);
  w.tabs[5]!.hidden = true;
  w.run_frames();
  assert.deepEqual(w.numbers(), ["3", "2", "1", "", "1", ""]);
  w.fire("TabMove");
  for (const tab of w.tabs) tab.writes.length = 0;
  w.run_frames();
  assert.deepEqual(w.tabs.flatMap((tab) => tab.writes), []);
});

test("a tab that is closing but still in the strip loses its number", () => {
  const w = on();
  w.tabs[3]!.closing = true;
  w.fire("TabClose");
  w.run_frames();
  assert.deepEqual(w.numbers(), ["2", "1", "", "", "1", "2"]);
});

test("a tab that arrives from another window with a number is numbered anew", () => {
  const w = on();
  const arrived = make_tab();
  arrived.querySelector(".tab-content")!.setAttribute(ATTRIBUTE, "7");
  w.tabs.push(arrived);
  w.fire("TabOpen");
  w.run_frames();
  assert.equal(arrived.number(), "4");
});

test("a state stored before the window starts and one written after both turn the numbers on", () => {
  assert.equal(on().tabs[0]!.number(), "2");
  const late = world();
  nothing_drawn(late);
  late.write();
  assert.equal(late.tabs[0]!.number(), "2");
  assert.equal(late.sheets.length, 1);
});

test("an add-on that starts after the window is heard", () => {
  const w = on();
  w.firefox.start_extension();
  w.emit("ready");
  nothing_drawn(w);
  w.write();
  assert.equal(w.tabs[0]!.number(), "2");
});

const OFF: Record<string, (w: ReturnType<typeof world>) => void> = {
  "the setting off": (w) => w.write({ relative_tab_numbers: undefined }),
  "the toolbar switch off": (w) => w.write({ enabled: false }),
  "the consent pref off": (w) => w.firefox.set_pref(false),
  "the add-on shutting down": (w) => w.emit("shutdown"),
  "another protocol version": (w) => w.write({ v: 2 }),
};

for (const [name, turn_off] of Object.entries(OFF)) {
  test(`${name} takes the numbers, the sheet and the tab listeners away at once, and a frame still to come draws nothing`, () => {
    const w = on_long_strip();
    w.fire("TabMove");
    turn_off(w);
    nothing_drawn(w);
    w.run_frames();
    nothing_drawn(w);
  });
}

test("a core that turns itself off takes the numbers, the sheet and the tab listeners away", () => {
  const w = on({ late_failure: true });
  assert.equal(w.firefox.Services.desertfox_browser_module, "off");
  nothing_drawn(w);
  w.run_frames();
  nothing_drawn(w);
});

test("the numbers come back when the setting does", () => {
  const w = on();
  w.write({ relative_tab_numbers: undefined });
  w.write();
  assert.equal(w.tabs[0]!.number(), "2");
  assert.equal(w.sheets.length, 1);
  assert.equal(w.tab_listener_count(), EVENTS.length);
});

test("closing the window takes everything away, and a frame still to come draws nothing", () => {
  const w = on_long_strip();
  const storage_with = w.storage_listener_count();
  w.fire("TabMove");
  w.window.close();
  nothing_drawn(w);
  assert.equal(w.storage_listener_count(), storage_with - 1);
  assert.equal(w.management_listener_count(), 0);
  w.run_frames();
  w.write();
  w.firefox.set_pref(true);
  nothing_drawn(w);
});

test("a private window shows numbers only with private window access", () => {
  nothing_drawn(on({ private_window: true }));
  assert.equal(on({ private_window: true, private_access: true }).tabs[0]!.number(), "2");
});

for (const broken of ["sheet", "tab_listener", "ready"] as const) {
  test(`a start that fails at ${broken} leaves nothing behind and does not say the part runs`, () => {
    const w = on({ break: broken });
    nothing_drawn(w);
    assert.equal(w.management_listener_count(), 0);
    w.write();
    w.firefox.set_pref(true);
    nothing_drawn(w);
    assert.match(w.firefox.errors.join("\n"), /DesertFox tab numbers: did not start/);
    assert.ok((w.firefox.hello() as { off: string[] }).off.includes("tab-numbers"));
  });
}

test("a window that starts says the part runs", () => {
  const w = world();
  assert.ok(!(w.firefox.hello() as { off: string[] }).off.includes("tab-numbers"));
});

test("a second state write reaches the window through one storage listener", () => {
  const w = world();
  const before = w.storage_listener_count();
  w.write();
  w.write({ relative_tab_numbers: undefined });
  w.write();
  assert.equal(w.storage_listener_count(), before);
  assert.equal(w.firefox.read_holder(STATE_KEY) !== undefined, true);
});
