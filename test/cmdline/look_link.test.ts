import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { follow_theme, follow_ui_style_file, follow_ui_style_pages, THEME_STORAGE_KEY } from "../../src/shared/theme/apply.ts";

test("the command line page has no fixed look link, because the page links the file of the stored style", () => {
  const html = readFileSync(new URL("../../src/cmdline/cmdline.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /ui_styles\//);
  assert.match(readFileSync(new URL("../../src/cmdline/page.ts", import.meta.url), "utf8"), /follow_ui_style_file\("cmdline\.css", false, follow_theme\(/);
});

type FakeLink = { rel: string; attrs: Record<string, string>; onload?: () => void; onerror?: () => void; removed: boolean; setAttribute(name: string, value: string): void; getAttribute(name: string): string | undefined; remove(): void };
type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;

// A page whose theme record the test sets, whose links the test loads by hand and whose theme sheet records what is put before it.
function fake_page(record: unknown) {
  const links: FakeLink[] = [];
  const placed: FakeLink[] = [];
  const listeners: Listener[] = [];
  const style = { visibility: "" };
  const create = (tag: string) => {
    if (tag !== "link") return { textContent: "", before: (link: FakeLink) => void placed.push(link) };
    const link: FakeLink = { rel: "", attrs: {}, removed: false, setAttribute: (name, value) => void (link.attrs[name] = value), getAttribute: (name) => link.attrs[name], remove: () => void (link.removed = true) };
    links.push(link);
    return link;
  };
  Object.assign(globalThis, {
    document: { createElement: create, head: { append: () => {} }, documentElement: { style } },
    browser: { storage: { local: { get: async () => ({ [THEME_STORAGE_KEY]: record }) }, onChanged: { addListener: (listener: Listener) => void listeners.push(listener) } } },
  });
  const change = (value: unknown) => listeners.forEach((listener) => listener({ [THEME_STORAGE_KEY]: { newValue: value } }, "local"));
  return { links, placed, style, change };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("the command line page links the file of the stored name before the theme sheet and stays hidden until it loads", async () => {
  const page = fake_page({ dark: {}, light: {}, ui_style: { name: "reticle", panels: "" } });
  follow_ui_style_file("cmdline.css", false, follow_theme(".x"));
  await settle();
  assert.equal(page.links.length, 1);
  assert.equal(page.links[0]!.attrs.href, "ui_styles/reticle/cmdline.css");
  assert.equal(page.placed[0], page.links[0]);
  assert.equal(page.style.visibility, "hidden");
  page.links[0]!.onload!();
  assert.equal(page.style.visibility, "");
});

test("a failed link load shows the page", async () => {
  const page = fake_page({ dark: {}, light: {}, ui_style: { name: "neovim", panels: "" } });
  follow_ui_style_file("cmdline.css", false, follow_theme(".x"));
  await settle();
  page.links[0]!.onerror!();
  assert.equal(page.style.visibility, "");
});

for (const [what, record] of [["an unknown name", { dark: {}, light: {}, ui_style: { name: "../evil", panels: "" } }], ["a record with no style", { dark: {}, light: {} }], ["no record", undefined], ["a name that is not text", { dark: {}, light: {}, ui_style: { name: 7, panels: "" } }]] as const) {
  test(`the command line page links the reticle file for ${what}`, async () => {
    const page = fake_page(record);
    follow_ui_style_file("cmdline.css", false, follow_theme(".x"));
    await settle();
    assert.equal(page.links[0]!.attrs.href, "ui_styles/reticle/cmdline.css");
  });
}

test("an open command line keeps its style when the stored name changes", async () => {
  const page = fake_page({ dark: {}, light: {}, ui_style: { name: "neovim", panels: "" } });
  follow_ui_style_file("cmdline.css", false, follow_theme(".x"));
  await settle();
  page.change({ dark: {}, light: {}, ui_style: { name: "reticle", panels: "" } });
  assert.equal(page.links.length, 1);
});

test("a live link swaps to the new file and drops the old one only once the new one has loaded", async () => {
  const page = fake_page({ dark: {}, light: {}, ui_style: { name: "neovim", panels: "" } });
  follow_ui_style_file("cmdline.css", true, follow_theme(".x"));
  await settle();
  page.links[0]!.onload!();
  page.change({ dark: {}, light: {}, ui_style: { name: "reticle", panels: "" } });
  assert.equal(page.links[1]!.attrs.href, "ui_styles/reticle/cmdline.css");
  assert.equal(page.links[0]!.removed, false);
  page.links[1]!.onload!();
  assert.equal(page.links[0]!.removed, true);
  page.change({ dark: {}, light: {}, ui_style: { name: "reticle", panels: "" } });
  assert.equal(page.links.length, 2);
});

test("a failed switch drops its link and keeps the loaded sheet tracked, so a later switch removes it", async () => {
  const page = fake_page({ dark: {}, light: {}, ui_style: { name: "reticle", panels: "" } });
  follow_ui_style_file("cmdline.css", true, follow_theme(".x"));
  await settle();
  page.links[0]!.onload!();
  page.change({ dark: {}, light: {}, ui_style: { name: "neovim", panels: "" } });
  page.links[1]!.onerror!();
  assert.equal(page.links[1]!.removed, true, "the failed link goes");
  assert.equal(page.links[0]!.removed, false, "the loaded sheet stays");
  page.change({ dark: {}, light: {}, ui_style: { name: "reticle", panels: "" } });
  assert.equal(page.links.length, 2, "back to the loaded style links nothing");
  page.change({ dark: {}, light: {}, ui_style: { name: "neovim", panels: "" } });
  page.links[2]!.onload!();
  assert.equal(page.links[0]!.removed, true, "the first sheet is not left behind");
});

test("a page links the pages layer of the stored style, falls back to Reticle for an unknown name, and swaps it when the style changes", async () => {
  const page = fake_page({ dark: {}, light: {}, ui_style: { name: "neovim", panels: "" } });
  follow_ui_style_pages(follow_theme(".x"));
  await settle();
  assert.equal(page.links[0]!.attrs.href, "ui_styles/neovim/pages.css");
  page.links[0]!.onload!();
  page.change({ dark: {}, light: {}, ui_style: { name: "other", panels: "" } });
  assert.equal(page.links[1]!.attrs.href, "ui_styles/reticle/pages.css");
  page.links[1]!.onload!();
  assert.equal(page.links[0]!.removed, true);
});

const style_record = (name: string) => ({ dark: {}, light: {}, ui_style: { name, panels: "" } });

test("on_switch runs once when a new sheet replaces a loaded one, and not on the first load", async () => {
  const page = fake_page(style_record("neovim"));
  const calls: string[] = [];
  follow_ui_style_pages(follow_theme(".x"), () => calls.push("switch"));
  await settle();
  page.links[0]!.onload!();
  assert.deepEqual(calls, [], "the first load is not a switch");
  page.change(style_record("terminal"));
  assert.deepEqual(calls, [], "the new sheet has not loaded yet");
  page.links[1]!.onload!();
  assert.deepEqual(calls, ["switch"]);
  assert.equal(page.links[0]!.removed, true, "the old sheet is gone when the callback runs");
});

test("on_switch does not run for a failed load or for a change that links nothing", async () => {
  const page = fake_page(style_record("neovim"));
  const calls: string[] = [];
  follow_ui_style_pages(follow_theme(".x"), () => calls.push("switch"));
  await settle();
  page.links[0]!.onload!();
  page.change(style_record("terminal"));
  page.links[1]!.onerror!();
  page.change(style_record("neovim"));
  assert.deepEqual(calls, []);
});

test("rapid switches run on_switch only for the sheet that loads, and a late load of a superseded sheet runs nothing", async () => {
  const page = fake_page(style_record("neovim"));
  const calls: string[] = [];
  follow_ui_style_pages(follow_theme(".x"), () => calls.push(page.links.filter((link) => !link.removed).map((link) => link.attrs.href).join()));
  await settle();
  page.links[0]!.onload!();
  page.change(style_record("terminal"));
  page.change(style_record("modern"));
  page.links[1]!.onload!();
  assert.deepEqual(calls, [], "the superseded sheet is ignored");
  page.links[2]!.onload!();
  assert.deepEqual(calls, ["ui_styles/modern/pages.css"]);
});

test("a switch before the first sheet has loaded is not a switch", async () => {
  const page = fake_page(style_record("neovim"));
  const calls: string[] = [];
  follow_ui_style_pages(follow_theme(".x"), () => calls.push("switch"));
  await settle();
  page.change(style_record("terminal"));
  page.links[0]!.onload!();
  page.links[1]!.onload!();
  assert.deepEqual(calls, []);
});

test("a page that sets no callback switches without one", async () => {
  const page = fake_page(style_record("neovim"));
  follow_ui_style_pages(follow_theme(".x"));
  await settle();
  page.links[0]!.onload!();
  page.change(style_record("terminal"));
  page.links[1]!.onload!();
  assert.equal(page.links[0]!.removed, true);
});
