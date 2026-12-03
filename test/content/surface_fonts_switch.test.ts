import assert from "node:assert/strict";
import { test } from "node:test";
import { THEME_STORAGE_KEY } from "../../src/shared/theme/apply.ts";

// Its own file: a surface module starts its storage watcher once per process.
test("a style change while the first faces load moves the gate to the new style, and the old load ending later changes nothing", async () => {
  const faces = new Set<{ family: string }>();
  let release_bytes: () => void = () => {};
  const bytes_wait = new Promise<void>((resolve) => (release_bytes = resolve));
  const listeners: Array<(changes: Record<string, { newValue?: unknown }>, area: string) => void> = [];
  Object.assign(globalThis, {
    browser: {
      runtime: { getURL: (path: string) => `moz-extension://x/${path}` },
      storage: {
        local: { get: async (key: string) => ({ [key]: key === THEME_STORAGE_KEY ? { dark: {}, light: {}, ui_style: { name: "reticle", panels: "" } } : "" }) },
        onChanged: { addListener: (listener: (typeof listeners)[number]) => void listeners.push(listener) },
      },
    },
    document: {
      fonts: faces,
      createElement: () => ({ textContent: "", style: {}, setAttribute: () => {}, isConnected: true, attachShadow: () => ({ append: () => {} }) }),
    },
    FontFace: class {
      family: string;
      constructor(family: string) {
        this.family = family;
      }
      load = async () => this;
    },
    fetch: async () => (await bytes_wait, { arrayBuffer: async () => new ArrayBuffer(1) }),
  });
  const { create_surface } = await import("../../src/content/surface.ts");
  const { host } = create_surface("desertfox-a", "", 1);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(host.style.visibility, "hidden", "the first style's faces are still loading");
  for (const listener of listeners) listener({ [THEME_STORAGE_KEY]: { newValue: { dark: {}, light: {}, ui_style: { name: "neovim", panels: "" } } } }, "local");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(host.style.visibility, "", "neovim has no faces, so the latest style is ready");
  release_bytes();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(host.style.visibility, "");
});
