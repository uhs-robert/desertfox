import assert from "node:assert/strict";
import { test } from "node:test";
import { THEME_STORAGE_KEY } from "../../src/shared/theme/apply.ts";

// Its own file: a surface module starts its storage watcher once per process.
test("a surface stays hidden until the style's faces are in the page's font set, so no frame shows the fallback face", async () => {
  const faces = new Set<{ family: string }>();
  let release_bytes: () => void = () => {};
  const bytes_wait = new Promise<void>((resolve) => (release_bytes = resolve));
  Object.assign(globalThis, {
    browser: {
      runtime: { getURL: (path: string) => `moz-extension://x/${path}` },
      storage: {
        local: { get: async (key: string) => ({ [key]: key === THEME_STORAGE_KEY ? { dark: {}, light: {}, ui_style: { name: "reticle", panels: "" } } : "" }) },
        onChanged: { addListener: () => {} },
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
  assert.equal(faces.size, 0);
  assert.equal(host.style.visibility, "hidden", "both reads returned, the faces have not");
  release_bytes();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([...faces].map((face) => face.family), ["desertfox-reticle-mono", "desertfox-reticle-sans"]);
  assert.equal(host.style.visibility, "");
});
