import assert from "node:assert/strict";
import { test } from "node:test";

// Its own file: the loader keeps a process-wide map of faces by family.
type Face = { family: string; bytes: ArrayBuffer; descriptors: { weight: string } };

const ADDRESS = "moz-extension://0123abcd-0000-4000-8000-00000000cafe/";
const faces = new Set<Face>();
const fetched: string[] = [];
let failing: string | undefined;
// Runs while a face loads, to stand in for another bundle's copy of the loader adding the same family.
let during_load: (() => void) | undefined;

class FakeFontFace implements Face {
  family: string;
  bytes: ArrayBuffer;
  descriptors: { weight: string };
  constructor(family: string, bytes: ArrayBuffer, descriptors: { weight: string }) {
    Object.assign(this, { family, bytes, descriptors });
    this.family = family;
    this.bytes = bytes;
    this.descriptors = descriptors;
  }
  load = async () => (during_load?.(), this);
}

Object.assign(globalThis, {
  browser: { runtime: { getURL: (path: string) => ADDRESS + path } },
  document: { fonts: faces },
  FontFace: FakeFontFace,
  fetch: async (address: string) => {
    fetched.push(address);
    if (address.includes(failing ?? "\0")) throw new Error("offline");
    return { arrayBuffer: async () => new TextEncoder().encode(address).buffer };
  },
});

const { load_style_fonts } = await import("../../src/content/panel_fonts.ts");

test("a style's faces join the page's font set from the fetched bytes, under private names with no address in them", async () => {
  await load_style_fonts("reticle");
  assert.deepEqual([...faces].map((face) => [face.family, face.descriptors.weight]), [["desertfox-reticle-mono", "400"], ["desertfox-reticle-sans", "300 700"]]);
  for (const face of faces) {
    assert.doesNotMatch(face.family, /moz-extension|0123abcd/);
    assert.match(new TextDecoder().decode(face.bytes), /^moz-extension:\/\/.*\/ui_styles\/reticle\/fonts\//);
  }
  assert.equal(fetched.length, 2);
});

test("a second call and a face already in the set fetch nothing", async () => {
  await load_style_fonts("reticle");
  assert.equal(fetched.length, 2);
  assert.equal(faces.size, 2);
});

test("neovim, an unknown name and no name load nothing", async () => {
  for (const name of ["neovim", "quickshell", "constructor", "__proto__", undefined]) await load_style_fonts(name);
  assert.equal(fetched.length, 2);
  assert.equal(faces.size, 2);
});

test("a failed read resolves with a warning, leaves no face and is tried again at the next call", async (t) => {
  faces.clear();
  fetched.length = 0;
  failing = "Jura";
  t.mock.method(console, "warn", () => {});
  await load_style_fonts("reticle");
  assert.deepEqual([...faces].map((face) => face.family), ["desertfox-reticle-mono"]);
  failing = undefined;
  await load_style_fonts("reticle");
  assert.deepEqual([...faces].map((face) => face.family), ["desertfox-reticle-mono", "desertfox-reticle-sans"]);
  assert.equal(fetched.filter((address) => address.includes("Jura")).length, 2);
  assert.equal(fetched.filter((address) => address.includes("ShareTech")).length, 1);
});

test("a family another bundle adds while this face loads is not added a second time", async () => {
  faces.clear();
  fetched.length = 0;
  during_load = () => {
    during_load = undefined;
    faces.add(new FakeFontFace("desertfox-reticle-mono", new ArrayBuffer(0), { weight: "400" }));
  };
  await load_style_fonts("reticle");
  assert.deepEqual([...faces].map((face) => face.family).sort(), ["desertfox-reticle-mono", "desertfox-reticle-sans"]);
});
