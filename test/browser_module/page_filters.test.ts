// The filter lists of a page hint session live in five places: the protocol, the module's core, the command table, chrome hints and the frame script of the content hints. This test reads each source and checks that the lists agree.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PAGE_HINT_ACTIONS, PAGE_HINT_FILTERS } from "../../src/shared/browser_module_protocol.ts";
import { STATE_FILTERS, TEXT_FILTERS } from "../../src/shared/browser_module_scope.ts";

const source = (file: string) => readFileSync(new URL(`../../browser_module/${file}`, import.meta.url), "utf8");
const list_named = (text: string, name: string): string[] => {
  const match = new RegExp(`(?:const|var) ${name} = \\[([^\\]]*)\\]`).exec(text);
  assert.ok(match, `${name} is missing`);
  return [...match![1]!.matchAll(/"([a-z_]+)"/g)].map((word) => word[1]!);
};

test("the filter and action lists of the protocol, the core, the command table and both collectors agree", () => {
  for (const file of ["desertfox-browser.js", "desertfox-commands.js"]) {
    assert.deepEqual(list_named(source(file), "PAGE_HINT_FILTERS"), [...PAGE_HINT_FILTERS], file);
    assert.deepEqual(list_named(source(file), "PAGE_HINT_ACTIONS"), [...PAGE_HINT_ACTIONS], file);
  }
  assert.deepEqual(list_named(source("desertfox-chrome-hints.js"), "PAGE_FILTERS"), [...PAGE_HINT_FILTERS]);
  assert.deepEqual(list_named(source("desertfox-content-hints.js"), "FILTERS"), [...PAGE_HINT_FILTERS]);
  for (const name of ["FOLLOW_FILTERS", "FOCUS_FILTERS"]) {
    const chrome = list_named(source("desertfox-chrome-hints.js"), name);
    assert.ok(chrome.length > 0 && chrome.every((filter) => (PAGE_HINT_FILTERS as readonly string[]).includes(filter)), name);
    assert.deepEqual(list_named(source("desertfox-content-hints.js"), name), chrome, name);
  }
  // The actions of `hx` and the lists they go with, in both collectors, and the links-only actions the collectors still take.
  for (const name of ["HOVER_FILTERS", "DOUBLE_CLICK_FILTERS", "DOWNLOAD_FILTERS", "ALWAYS_ENTER_ACTIONS", "LINK_ACTIONS"]) {
    const chrome = list_named(source("desertfox-chrome-hints.js"), name);
    assert.ok(chrome.length > 0, name);
    assert.deepEqual(list_named(source("desertfox-content-hints.js"), name), chrome, name);
  }
  assert.deepEqual(list_named(source("desertfox-chrome-hints.js"), "ALWAYS_ENTER_ACTIONS"), ["double_click", "download"]);
  for (const name of ["HOVER_FILTERS", "DOUBLE_CLICK_FILTERS", "DOWNLOAD_FILTERS"]) assert.ok(list_named(source("desertfox-chrome-hints.js"), name).every((filter) => (PAGE_HINT_FILTERS as readonly string[]).includes(filter)), name);
  // The extension's own table, which decides what it lists and sends. The frames filter belongs to `hint_frames` and has its own mapping (`frame_choice`).
  for (const [action, name] of [["hover", "HOVER_FILTERS"], ["double_click", "DOUBLE_CLICK_FILTERS"], ["download", "DOWNLOAD_FILTERS"]] as const) assert.deepEqual([...STATE_FILTERS[action]!], list_named(source("desertfox-chrome-hints.js"), name).filter((filter) => filter !== "frames"), action);
  // The actions of `ht`: the same list in both collectors and in the extension's table, each with the one filter `every`, and the same byte cap. The picture copy has the one filter `images` and the same pixel and byte caps.
  assert.deepEqual(list_named(source("desertfox-chrome-hints.js"), "TEXT_ACTIONS"), Object.keys(TEXT_FILTERS).filter((action) => action !== "copy_image"));
  assert.deepEqual(list_named(source("desertfox-content-hints.js"), "TEXT_ACTIONS"), Object.keys(TEXT_FILTERS).filter((action) => action !== "copy_image"));
  assert.deepEqual([...TEXT_FILTERS.copy_image!], ["images"]);
  for (const file of ["desertfox-chrome-hints.js", "desertfox-content-hints.js"]) {
    assert.ok(source(file).includes('const IMAGE_ACTION = "copy_image";'), file);
    assert.ok(source(file).includes('if (action === IMAGE_ACTION) return filter === "images";'), `${file} takes a picture copy with another filter`);
    assert.equal(/const MAX_IMAGE_PIXELS = ([^;]+);/.exec(source(file))?.[1], "1 << 24", file);
  }
  assert.equal(/const MAX_IMAGE_BYTES = ([^;]+);/.exec(source("desertfox-chrome-hints.js"))?.[1], "8 * 1024 * 1024");
  for (const file of ["desertfox-chrome-hints.js", "desertfox-content-hints.js"]) assert.ok(source(file).includes("8 * 1024 * 1024"), file);
  for (const file of ["desertfox-chrome-hints.js", "desertfox-content-hints.js"]) {
    assert.equal(/const MAX_COPY_BYTES = (\d+);/.exec(source(file))?.[1], "65536", file);
    assert.ok(source(file).includes('if (TEXT_ACTIONS.includes(action)) return filter === "every";'), `${file} takes a text copy with another filter`);
  }
  // The actions of `visual_hints`: only chrome hints holds them, with the prose filter, and the frame script of a content page takes neither.
  assert.deepEqual(list_named(source("desertfox-chrome-hints.js"), "VISUAL_ACTIONS"), ["caret", "visual"]);
  assert.ok(source("desertfox-chrome-hints.js").includes('if (VISUAL_ACTIONS.includes(action)) return filter === "prose";'), "chrome hints take a caret or visual pick with another filter");
  assert.ok(!source("desertfox-content-hints.js").includes("VISUAL_ACTIONS"));
  assert.ok(Object.entries(TEXT_FILTERS).every(([action, filters]) => filters.includes(action === "copy_image" ? "images" : "every")));
  // The frames filter of `hint_frames` goes with a focus, a hover, a copy and (with `hint_inspect`) an inspect in both collectors, and with no other action.
  for (const file of ["desertfox-chrome-hints.js", "desertfox-content-hints.js"]) {
    assert.ok(source(file).includes('if (filter === "frames") return action === "yank" || action === "inspect";') || source(file).includes('if (filter === "frames") return action === "yank" || action === INSPECT_ACTION;'), `${file} takes a frame with another action`);
    for (const name of ["FOCUS_FILTERS", "HOVER_FILTERS"]) assert.ok(list_named(source(file), name).includes("frames"), `${file} ${name}`);
    for (const name of ["FOLLOW_FILTERS", "DOUBLE_CLICK_FILTERS", "DOWNLOAD_FILTERS"]) assert.equal(list_named(source(file), name).includes("frames"), false, `${file} ${name}`);
  }
});
