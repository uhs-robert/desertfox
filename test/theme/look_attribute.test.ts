import assert from "node:assert/strict";
import { test } from "node:test";
import { follow_theme_and_look, THEME_STORAGE_KEY } from "../../src/shared/theme/apply.ts";
import type { StoredTheme } from "../../src/shared/theme/apply.ts";
import { load_theme } from "../../src/shared/theme/load.ts";

const moonlight = load_theme("oasis_moonlight", 3)!;
const stored: StoredTheme = { dark: moonlight.dark, light: moonlight.light };

type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;

// A page whose matching elements record the attribute writes, and a storage the test fires changes into.
function fake_page() {
  const attributes = new Map<string, string>();
  const writes: string[] = [];
  const node = {
    setAttribute: (name: string, value: string) => { attributes.set(name, value); writes.push(`set ${name}`); },
    removeAttribute: (name: string) => { attributes.delete(name); writes.push(`remove ${name}`); },
  };
  const listeners: Listener[] = [];
  Object.assign(globalThis, {
    document: { createElement: () => ({ textContent: "" }), head: { append: () => {} }, documentElement: { style: {} }, querySelectorAll: () => [node] },
    browser: { storage: { local: { get: async () => ({ [THEME_STORAGE_KEY]: stored }) }, onChanged: { addListener: (listener: Listener) => void listeners.push(listener) } } },
  });
  const fire = (theme: StoredTheme) => listeners.forEach((listener) => listener({ [THEME_STORAGE_KEY]: { newValue: theme } }, "local"));
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { attributes, writes, fire, settled };
}

test("follow_theme_and_look writes data-look for the reticle look and removes it when the look goes back to classic", async () => {
  const page = fake_page();
  follow_theme_and_look(".x");
  await page.settled();
  assert.deepEqual(page.writes, [], "a classic theme leaves the page alone");
  page.fire({ ...stored, look: "reticle" });
  assert.equal(page.attributes.get("data-look"), "reticle");
  page.fire(stored);
  assert.equal(page.attributes.has("data-look"), false);
  assert.deepEqual(page.writes, ["set data-look", "remove data-look"]);
});

test("a stored theme from before the look setting reads as classic", async () => {
  const page = fake_page();
  follow_theme_and_look(".x");
  await page.settled();
  page.fire({ dark: moonlight.dark, light: moonlight.light });
  assert.equal(page.attributes.has("data-look"), false);
});
