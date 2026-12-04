// The bar's part in the hello and its pending keys across windows: the part is process-wide, so it follows the set of windows that have a bar, and a window redraws only for its own pending keys.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BAR_CONFIG, create_bar_fixture } from "./statusbar_window.ts";

type Core = {
  set_hello_flag(name: string, on: boolean): boolean;
  set_pending_keys(win: unknown, source: string, keys: string[] | undefined): boolean;
  watch_pending(fn: (win: unknown) => void): () => void;
  take_keys(taker: Record<string, unknown>): void;
};

const state = (tab: Record<string, unknown> = {}) => ({ v: 1, enabled: true, keys: [], tabs: { "1": { mode: "normal", live: true, ...tab } }, bar: BAR_CONFIG });
// Whether the hello says the bar's part runs, or undefined with no hello.
const bar_part = (fixture: { firefox: { hello(): unknown } }) => {
  const hello = fixture.firefox.hello() as { off?: string[] } | undefined;
  return hello === undefined ? undefined : !(hello.off ?? []).includes("statusbar");
};
const ON = true;
const OFF = false;

function two_windows() {
  const first = create_bar_fixture();
  first.firefox.start_extension({ private_access: true });
  first.load();
  const second = create_bar_fixture({ firefox: first.firefox });
  second.load();
  for (const fixture of [first, second]) (fixture.firefox.write_state(state()), fixture.run_frames());
  return { first, second, core: first.firefox.Services.desertfox_browser_module as Core };
}

test("two windows: closing one keeps the part on, closing both turns it off", () => {
  const { first, second } = two_windows();
  assert.deepEqual(bar_part(first), ON);
  first.window.close();
  assert.deepEqual(bar_part(second), ON, "the other window still has a bar");
  second.window.close();
  assert.deepEqual(bar_part(second), OFF);
});

test("the first window closes and the second still syncs, then its close turns the part off", () => {
  const { first, second } = two_windows();
  first.window.close();
  (first.window.win as { closed: boolean }).closed = true;
  first.firefox.set_named_pref("desertfox.browser_module.statusbar", false);
  assert.deepEqual(bar_part(second), OFF);
  first.firefox.set_named_pref("desertfox.browser_module.statusbar", undefined);
  assert.deepEqual(bar_part(second), ON);
  second.window.close();
  assert.deepEqual(bar_part(second), OFF);
});

test("a window that is closed but never fired unload is not counted", () => {
  const { first, second } = two_windows();
  (first.window.win as { closed: boolean }).closed = true;
  second.window.close();
  assert.deepEqual(bar_part(second), OFF);
});

test("with the core off, a pref change still schedules a draw and nothing throws", () => {
  const { first } = two_windows();
  first.firefox.Services.desertfox_browser_module = "off";
  first.run_frames();
  first.firefox.set_named_pref("desertfox.browser_module.statusbar", false);
  assert.equal(first.run_frames() > 0, true);
  assert.equal(first.firefox.errors.filter((text) => text.includes("switch change failed")).length, 0);
  first.window.close();
});

test("a window opened after the part went off turns it on again", () => {
  const { first, second } = two_windows();
  first.window.close();
  second.window.close();
  assert.deepEqual(bar_part(first), OFF);
  const third = create_bar_fixture({ firefox: first.firefox });
  third.load();
  assert.deepEqual(bar_part(third), ON);
});

test("the kill pref turns the part off while two windows are open, and clearing it turns it on", () => {
  const { first } = two_windows();
  first.firefox.set_named_pref("desertfox.browser_module.statusbar", false);
  assert.deepEqual(bar_part(first), OFF);
  first.firefox.set_named_pref("desertfox.browser_module.statusbar", undefined);
  assert.deepEqual(bar_part(first), ON);
});

test("the hello lists statusbar as off while the bar pref is off and takes it out when the bar comes back", () => {
  const { first } = two_windows();
  const statusbar_off = () => ((first.firefox.hello() as { off?: string[] }).off ?? []).includes("statusbar");
  assert.equal(statusbar_off(), false);
  first.firefox.set_named_pref("desertfox.browser_module.statusbar", false);
  assert.equal(statusbar_off(), true);
  first.firefox.set_named_pref("desertfox.browser_module.statusbar", undefined);
  assert.equal(statusbar_off(), false);
});

test("a draw failure in one window turns the part off for both, and a later window does not bring it back", () => {
  const { first, second } = two_windows();
  Object.defineProperty(first.window.win.gBrowser, "visibleTabs", {
    get: () => {
      throw new Error("visibleTabs changed");
    },
  });
  first.firefox.write_state(state({ mode: "insert" }));
  first.run_frames();
  assert.deepEqual(bar_part(first), OFF);
  second.run_frames();
  assert.equal(second.bar()!.hasAttribute("data-on"), false, "the other bar stops at its next draw");
  const third = create_bar_fixture({ firefox: first.firefox });
  third.load();
  assert.deepEqual(bar_part(first), OFF);
  assert.equal(third.bar()!.hasAttribute("data-on"), false);
});

test("a core without the hello call or the pending hooks gets no bar and no part", () => {
  for (const missing of ["set_hello_flag", "watch_pending", "module_pending"]) {
    const first = create_bar_fixture();
    first.firefox.start_extension({ private_access: true });
    first.load();
    const live = first.firefox.Services.desertfox_browser_module as Record<string, unknown>;
    delete live[missing];
    const second = create_bar_fixture({ firefox: first.firefox });
    second.load();
    assert.equal(second.bar(), null, missing);
    assert.equal(second.firefox.errors.filter((text) => text.includes("did not start")).length, 1, missing);
    assert.equal(second.sheets.size, 0);
    first.window.close();
    if (missing !== "set_hello_flag") assert.deepEqual(bar_part(first), OFF, missing);
  }
});

// A window opened between an update and the restart runs this file against the old core, which refuses the part name and returns false.
test("a core whose set_hello_flag refuses the part still gets a bar that draws", () => {
  const first = create_bar_fixture();
  first.firefox.start_extension({ private_access: true });
  first.load();
  const live = first.firefox.Services.desertfox_browser_module as Record<string, unknown>;
  const calls: unknown[] = [];
  live.set_hello_flag = (...args: unknown[]) => (calls.push(args), false);
  const second = create_bar_fixture({ firefox: first.firefox });
  second.load();
  second.firefox.write_state(state({ mode: "insert" }));
  second.run_frames();
  assert.notEqual(second.bar(), null);
  assert.equal(second.bar()!.hasAttribute("data-on"), true);
  assert.deepEqual(calls.at(-1), ["statusbar", true]);
  assert.equal(second.firefox.errors.filter((text) => text.includes("did not start")).length, 0);
});

test("the pending subscription is taken back at unload", () => {
  const first = create_bar_fixture();
  first.firefox.start_extension({ private_access: true });
  first.load();
  const core = first.firefox.Services.desertfox_browser_module as Core;
  let active = 0;
  const watch = core.watch_pending;
  core.watch_pending = (fn) => {
    active++;
    const stop = watch(fn);
    return () => (active--, stop());
  };
  const second = create_bar_fixture({ firefox: first.firefox });
  second.load();
  assert.equal(active, 1);
  second.window.close();
  assert.equal(active, 0);
});

test("keys the sidebar holds show in the bar when DesertFox has none, and a record's keys and count win", () => {
  const { first, core } = two_windows();
  const win = first.inner_win();
  assert.equal(core.set_pending_keys(win, "sidebar", ["g"]), true);
  assert.equal(first.run_frames() > 0, true, "the change asks for a draw");
  assert.deepEqual(first.widgets("left"), ["NORMAL", "g"]);
  first.firefox.write_state(state({ pending: ["x"] }));
  first.run_frames();
  assert.deepEqual(first.widgets("left"), ["NORMAL", "x"]);
  first.firefox.write_state(state({ count: 4 }));
  first.run_frames();
  assert.deepEqual(first.widgets("left"), ["NORMAL", "4"]);
  first.firefox.write_state(state());
  first.run_frames();
  core.set_pending_keys(win, "sidebar", undefined);
  first.run_frames();
  assert.deepEqual(first.widgets("left"), ["NORMAL"]);
});

test("the keys and count the taker holds show on a page with no record", () => {
  const { first, core } = two_windows();
  let held: unknown = { keys: ["g", "g"], count: 12 };
  core.take_keys({ key: () => false, field_key: () => false, reset: () => undefined, pending: () => held });
  first.firefox.write_state(state());
  first.run_frames();
  assert.deepEqual(first.widgets("left"), ["NORMAL", "12gg"]);
  held = { keys: "g", count: -1 };
  first.firefox.write_state(state({ mode: "normal" }));
  first.run_frames();
  assert.deepEqual(first.widgets("left"), ["NORMAL"], "a hostile answer draws nothing");
  held = undefined;
  first.firefox.write_state(state());
  first.run_frames();
  assert.deepEqual(first.widgets("left"), ["NORMAL"]);
});

test("pending keys of another window never redraw this one", () => {
  const { first, second, core } = two_windows();
  first.run_frames();
  second.run_frames();
  core.set_pending_keys(second.inner_win(), "range", ["g"]);
  assert.equal(first.run_frames(), 0, "no frame for the other window's keys");
  assert.equal(second.run_frames() > 0, true);
  assert.deepEqual(second.widgets("left"), ["NORMAL", "g"]);
  assert.deepEqual(first.widgets("left"), ["NORMAL"]);
});
