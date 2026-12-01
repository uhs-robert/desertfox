import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { is_extension_page } from "../../src/background/extension_page.ts";

const ID = "test@desertfox";
const ORIGIN = "moz-extension://abc/";
const manifest = JSON.parse(readFileSync(new URL("../../src/manifest.json", import.meta.url), "utf8")) as { web_accessible_resources: unknown[] };

const passes = (file: string, at: { frameId?: number; tab?: { url: string } } = {}) => is_extension_page({ id: ID, url: ORIGIN + file, ...at }, ID, ORIGIN);
const in_own_tab = (file: string) => passes(file, { frameId: 0, tab: { url: ORIGIN + file } });

test("cmdline.html with no tab is no extension page, at any address", () => {
  for (const file of ["cmdline.html", "cmdline.html?panel=0f8fad5b-d9cb-469f-a165-70867728950e", "cmdline.html#x", "cmdline.html?a=/help.html", "cmdline.html#/help.html"]) {
    assert.equal(passes(file), false, file);
    assert.equal(passes(file, { frameId: 0 }), false, `${file} with frame id 0`);
  }
});

test("cmdline.html that a tab shows at the top is no extension page", () => {
  for (const file of ["cmdline.html", "cmdline.html?panel=0f8fad5b-d9cb-469f-a165-70867728950e", "cmdline.html#x"]) assert.equal(in_own_tab(file), false, file);
});

test("the pages a site cannot load stay extension pages: the popup with no tab, help and the new tab page in a tab", () => {
  assert.equal(passes("popup.html"), true);
  assert.equal(passes("home.html#/settings"), true);
  for (const file of ["home.html", "home.html#/settings", "home.html#/cmdline.html", "home.html?from=/cmdline.html", "newtab.html"]) assert.equal(in_own_tab(file), true, file);
});

test("the devtools page passes under its own address, as its port asks", () => {
  assert.equal(is_extension_page({ id: ID, url: `${ORIGIN}devtools.html` }, ID, `${ORIGIN}devtools.html`), true);
  assert.equal(is_extension_page({ id: ID, url: `${ORIGIN}cmdline.html` }, ID, `${ORIGIN}devtools.html`), false);
});

test("every web-accessible resource of the manifest is refused, with a tab and without", () => {
  assert.ok(manifest.web_accessible_resources.length > 0);
  for (const resource of manifest.web_accessible_resources) {
    assert.ok(typeof resource === "string", "a Manifest V3 entry is an object, which this test must learn to read");
    assert.equal(passes(resource), false, resource);
    assert.equal(in_own_tab(resource), false, `${resource} in a tab`);
  }
});
