// The reviewed list of about: pages (test/key/about_pages.ts) and the module's own tables name the same pages.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CONTENT_PAGES, LEFT_OUT, OTHER_ROUTES, PARENT_PAGES } from "../key/about_pages.ts";

const read = (name: string) => readFileSync(new URL(`../../browser_module/${name}`, import.meta.url), "utf8");

// The keys of the `PAGE_HINT_PAGES` object, which sit at one fixed indent. A hyphenated key is quoted.
function parent_table_names() {
  const source = read("desertfox-chrome-hints.js");
  const body = /const PAGE_HINT_PAGES = \{\n([\s\S]*?)\n    \};/.exec(source)?.[1] ?? "";
  return [...body.matchAll(/^      "?([a-z-]+)"?: /gm)].map((match) => match[1]!);
}
function content_table_names() {
  const list = /const PRIVILEGED_PAGES = \[([^\]]*)\]/.exec(read("desertfox-content-hints.js"))?.[1] ?? "";
  return [...list.matchAll(/"([a-z-]+)"/g)].map((match) => match[1]!);
}

test("the parent pages of the reviewed list are the rows of the module's table", () => {
  const table = parent_table_names();
  // Firefox shows about:performance as about:processes, and the list has the page it shows.
  assert.deepEqual([...table].sort(), [...PARENT_PAGES].sort());
});

test("the content pages of the reviewed list are the frame script's kinds", () => {
  assert.deepEqual([...content_table_names()].sort(), [...CONTENT_PAGES].sort());
});

test("no page is in two groups, and every left-out page says why", () => {
  const all = [...PARENT_PAGES, ...CONTENT_PAGES, ...OTHER_ROUTES, ...Object.keys(LEFT_OUT)];
  assert.deepEqual(all.filter((name, index) => all.indexOf(name) !== index), []);
  for (const [name, why] of Object.entries(LEFT_OUT)) assert.ok(why.length > 0, name);
  for (const name of all) assert.match(name, /^[a-z-]+$/);
});
