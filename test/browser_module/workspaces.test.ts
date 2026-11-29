// The workspace sheet: one fixed user sheet per browser window, loaded while the module is on and removed with the setting and with the window.
import assert from "node:assert/strict";
import { test } from "node:test";
import { create_firefox, source_of } from "./fake_firefox.ts";

const WORKSPACES_FILE = "desertfox-workspaces.js";
const USER_SHEET = 1;

const ADDON_ID = "desertfox@uhs-robert";

// Firefox's notice store: the calls the file makes, whether the user confirmed, and whether the add-on is installed.
function notice_world(options: { confirmed?: boolean; installed?: boolean; throws?: boolean } = {}) {
  const calls = { confirmed_types: [] as unknown[], checks: [] as string[], lookups: [] as string[], set: [] as string[] };
  class ExtensionControlledPopup {
    constructor(args: { confirmedType: string }) {
      calls.confirmed_types.push(args.confirmedType);
    }
    userHasConfirmed(id: string) {
      calls.checks.push(id);
      if (options.throws) throw new Error("renamed");
      return options.confirmed === true;
    }
    async setConfirmation(id: string) {
      calls.set.push(id);
    }
  }
  const listeners: { onInstalled(addon: { id: string }): void; onEnabled(addon: { id: string }): void }[] = [];
  const AddonManager = {
    addAddonListener: (listener: { onInstalled(addon: { id: string }): void; onEnabled(addon: { id: string }): void }) => void listeners.push(listener),
    removeAddonListener: (listener: unknown) => void listeners.splice(listeners.indexOf(listener as never), 1),
    getAddonByID: async (id: string) => {
      calls.lookups.push(id);
      return options.installed === false ? null : { id };
    },
  };
  return { calls, listeners, module_exports: { ExtensionControlledPopup, AddonManager } };
}

function fixture(pref: boolean | null = true, notice: ReturnType<typeof notice_world> = notice_world()) {
  const firefox = create_firefox({ pref, extra_files: { [WORKSPACES_FILE]: source_of(WORKSPACES_FILE) } });
  firefox.module_exports = notice.module_exports;
  const window = firefox.make_window();
  const loads: { uri: string; origin: number }[] = [];
  const removes: { uri: string; origin: number }[] = [];
  Object.assign(window.win.windowUtils, {
    USER_SHEET,
    loadSheetUsingURIString: (uri: string, origin: number) => void loads.push({ uri, origin }),
    removeSheetUsingURIString: (uri: string, origin: number) => void removes.push({ uri, origin }),
  });
  firefox.start_extension({ private_access: true });
  window.load();
  return { firefox, window, loads, removes };
}

test("the window loads one user sheet that hides a group with no shown tab, through a descendant test", () => {
  const { loads, firefox } = fixture();
  assert.equal(loads.length, 1);
  assert.equal(loads[0]!.origin, USER_SHEET);
  const css = decodeURIComponent(loads[0]!.uri.replace("data:text/css;charset=utf-8,", ""));
  assert.equal(css, "tab-group:not(:has(tab:not([hidden]))) { display: none !important; }");
  assert.deepEqual(firefox.errors, []);
});

test("the window's close removes the sheet once", () => {
  const { window, loads, removes } = fixture();
  window.close();
  assert.deepEqual(removes, loads);
  window.close();
  assert.equal(removes.length, 1);
});

test("the sheet follows the module setting", () => {
  const { firefox, loads, removes } = fixture(null);
  assert.equal(loads.length, 0);
  firefox.set_pref(true);
  assert.equal(loads.length, 1);
  firefox.set_pref(true);
  assert.equal(loads.length, 1);
  firefox.set_pref(false);
  assert.deepEqual(removes, loads);
});

test("a second window has its own sheet, and closing one leaves the other", () => {
  const first = fixture();
  const second = first.firefox.make_window();
  const second_loads: string[] = [];
  const second_removes: string[] = [];
  Object.assign(second.win.windowUtils, {
    USER_SHEET,
    loadSheetUsingURIString: (uri: string) => void second_loads.push(uri),
    removeSheetUsingURIString: (uri: string) => void second_removes.push(uri),
  });
  second.load();
  assert.equal(second_loads.length, 1);
  first.window.close();
  assert.equal(second_removes.length, 0);
});

test("the sheet leaves at the next pref change once the core has turned itself off", () => {
  const { firefox, loads, removes } = fixture();
  (firefox.Services as Record<string, unknown>).desertfox_browser_module = "off";
  firefox.set_pref(true);
  assert.deepEqual(removes, loads);
});

test("a pref of the wrong type removes the sheet and throws nothing", () => {
  const { firefox, loads, removes } = fixture();
  assert.equal(loads.length, 1);
  assert.doesNotThrow(() => firefox.set_pref("yes"));
  assert.deepEqual(removes, loads);
});

test("a start that fails removes only what it added", () => {
  const firefox = create_firefox({ extra_files: { [WORKSPACES_FILE]: source_of(WORKSPACES_FILE) } });
  const window = firefox.make_window();
  const removed_observers: string[] = [];
  const prefs = (firefox.Services as { prefs: { addObserver(): void; removeObserver(): void } }).prefs;
  prefs.addObserver = () => {
    throw new Error("no observer");
  };
  prefs.removeObserver = () => void removed_observers.push("observer");
  Object.assign(window.win.windowUtils, { USER_SHEET, loadSheetUsingURIString: () => assert.fail("loaded"), removeSheetUsingURIString: () => assert.fail("removed") });
  firefox.start_extension({ private_access: true });
  window.load();
  assert.deepEqual(removed_observers, []);
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("consent on confirms the hidden tabs notice once, for DesertFox's own id only", async () => {
  const notice = notice_world();
  const { firefox } = fixture(true, notice);
  await settle();
  assert.deepEqual(notice.calls.confirmed_types, ["tabHideNotification"]);
  assert.deepEqual(notice.calls.set, [ADDON_ID]);
  assert.deepEqual(firefox.errors, []);
});

test("consent that turns on later confirms the notice, and turning it off undoes nothing", async () => {
  const notice = notice_world();
  const { firefox } = fixture(null, notice);
  await settle();
  assert.deepEqual(notice.calls.set, []);
  firefox.set_pref(true);
  await settle();
  assert.deepEqual(notice.calls.set, [ADDON_ID]);
  firefox.set_pref(false);
  await settle();
  assert.deepEqual(notice.calls.set, [ADDON_ID]);
});

test("a notice the user already confirmed is left alone", async () => {
  const notice = notice_world({ confirmed: true });
  fixture(true, notice);
  await settle();
  assert.deepEqual(notice.calls.checks, [ADDON_ID]);
  assert.deepEqual(notice.calls.set, []);
});

test("an add-on that is not installed is skipped", async () => {
  const notice = notice_world({ installed: false });
  const { firefox } = fixture(true, notice);
  await settle();
  assert.deepEqual(notice.calls.lookups, [ADDON_ID]);
  assert.deepEqual(notice.calls.set, []);
  assert.deepEqual(firefox.errors, []);
});

test("consent off touches no Firefox notice code", async () => {
  const notice = notice_world();
  fixture(false, notice);
  await settle();
  assert.deepEqual(notice.calls, { confirmed_types: [], checks: [], lookups: [], set: [] });
});

test("a Firefox call that throws is logged and the sheet still loads", async () => {
  const notice = notice_world({ throws: true });
  const { firefox, loads } = fixture(true, notice);
  await settle();
  assert.equal(loads.length, 1);
  assert.equal(notice.calls.set.length, 0);
  assert.equal(firefox.errors.length, 1);
  assert.match(firefox.errors[0]!, /did not accept the hidden tabs notice/);
});

test("an install of DesertFox after the window loaded confirms the notice, another add-on's install does not, and the window's close drops the listener", async () => {
  const notice = notice_world({ installed: false });
  const { window } = fixture(true, notice);
  await settle();
  assert.equal(notice.listeners.length, 1);
  notice.listeners[0]!.onInstalled({ id: "other@example.test" });
  await settle();
  assert.deepEqual(notice.calls.lookups, [ADDON_ID]);
  notice.listeners[0]!.onInstalled({ id: ADDON_ID });
  await settle();
  assert.deepEqual(notice.calls.lookups, [ADDON_ID, ADDON_ID]);
  window.close();
  assert.equal(notice.listeners.length, 0);
});

test("an install with consent off confirms nothing", async () => {
  const notice = notice_world();
  fixture(false, notice);
  notice.listeners[0]!.onInstalled({ id: ADDON_ID });
  await settle();
  assert.deepEqual(notice.calls.set, []);
});

test("DesertFox enabled again after the window loaded confirms the notice, and another add-on or consent off does not", async () => {
  const notice = notice_world({ installed: false });
  const { firefox } = fixture(true, notice);
  await settle();
  notice.listeners[0]!.onEnabled({ id: "other@example.test" });
  await settle();
  assert.deepEqual(notice.calls.lookups, [ADDON_ID]);
  notice.listeners[0]!.onEnabled({ id: ADDON_ID });
  await settle();
  assert.deepEqual(notice.calls.lookups, [ADDON_ID, ADDON_ID]);
  firefox.set_pref(false);
  notice.listeners[0]!.onEnabled({ id: ADDON_ID });
  await settle();
  assert.deepEqual(notice.calls.lookups, [ADDON_ID, ADDON_ID]);
});
