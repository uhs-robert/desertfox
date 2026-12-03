import assert from "node:assert/strict";
import { test } from "node:test";
import { create_surface } from "../../src/content/surface.ts";
import { THEME_STORAGE_KEY, USER_CSS_STORAGE_KEY } from "../../src/shared/theme/apply.ts";
import type { StoredTheme } from "../../src/shared/theme/apply.ts";
import { load_theme } from "../../src/shared/theme/load.ts";

// Its own file: a surface module starts its storage watcher once per process.
const moonlight = load_theme("oasis_moonlight", 3)!;
const record = (panels: string): StoredTheme => ({ dark: moonlight.dark, light: moonlight.light, ui_style: { name: "neovim", panels } });

type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;
type Node = { textContent: string; style: Record<string, string>; className?: string };

test("a surface holds its sheets as structure, look, theme, user, and a changed ui style restyles it with no remount", async () => {
  const listeners: Listener[] = [];
  Object.assign(globalThis, {
    browser: {
      storage: {
        local: { get: async (key: string) => ({ [key]: key === THEME_STORAGE_KEY ? record(".a { color: red }") : "user rule" }) },
        onChanged: { addListener: (listener: Listener) => void listeners.push(listener) },
      },
    },
  });
  const appended: Node[] = [];
  const element = () => ({ textContent: "", style: {}, setAttribute: () => {}, isConnected: true, attachShadow: () => ({ append: (...nodes: Node[]) => void appended.push(...nodes) }) });
  Object.assign(globalThis, { document: { createElement: element } });
  const { host } = create_surface("desertfox-a", "structure rule", 1);
  const [structure, look, theme, user, text] = appended as [Node, Node, Node, Node, Node];
  assert.equal(host.style.visibility, "hidden", "hidden until the one record read returns, so no frame shows without the look");
  assert.equal(structure.textContent, "structure rule");
  assert.equal(look.textContent, "", "no look before the record arrives");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(look.textContent, ".a { color: red }");
  assert.match(theme.textContent, /--desertfox-primary/);
  assert.equal(user.textContent, "user rule");
  assert.equal(text.textContent, "");
  assert.equal(host.style.visibility, "", "shown once both reads returned");
  for (const listener of listeners) listener({ [THEME_STORAGE_KEY]: { newValue: record(".b { color: blue }") } }, "local");
  assert.equal(look.textContent, ".b { color: blue }", "a ui_style change restyles the live surface");
  for (const listener of listeners) listener({ [THEME_STORAGE_KEY]: { newValue: { dark: moonlight.dark, light: moonlight.light } } }, "local");
  assert.equal(look.textContent, "", "a record with no style leaves structure only");
  void USER_CSS_STORAGE_KEY;
});
