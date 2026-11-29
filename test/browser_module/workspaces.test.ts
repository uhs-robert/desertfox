// The workspace sheet: one fixed user sheet per browser window, loaded while the module is on and removed with the setting and with the window.
import assert from "node:assert/strict";
import { test } from "node:test";
import { create_firefox, source_of } from "./fake_firefox.ts";

const WORKSPACES_FILE = "desertfox-workspaces.js";
const USER_SHEET = 1;

function fixture(pref: boolean | null = true) {
  const firefox = create_firefox({ pref, extra_files: { [WORKSPACES_FILE]: source_of(WORKSPACES_FILE) } });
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
