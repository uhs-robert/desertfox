import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_PAGE_PX, parse_page_box } from "../../src/shared/browser_module_page_box.ts";
import { source_of } from "../browser_module/fake_firefox.ts";

test("four numbers with a size are a rect", () => {
  assert.deepEqual(parse_page_box("[-1200,-0.5,2000,3000.25]"), { x: -1200, y: -0.5, width: 2000, height: 3000.25 });
  assert.deepEqual(parse_page_box(JSON.stringify([-MAX_PAGE_PX, 0, MAX_PAGE_PX, MAX_PAGE_PX])), { x: -MAX_PAGE_PX, y: 0, width: MAX_PAGE_PX, height: MAX_PAGE_PX });
});

test("anything else is refused whole", () => {
  for (const bad of [
    undefined, "", "x", "null", "{}", "[]", "[0,0,10]", "[0,0,10,10,10]", '["0",0,10,10]', "[0,0,null,10]", "[0,0,NaN,10]", "[0,0,Infinity,10]", "[0,0,1e999,10]",
    "[0,0,0,10]", "[0,0,10,0]", "[0,0,-10,10]", "[0,0,10,-1]", "[0,0,[10],10]", `[0,0,${MAX_PAGE_PX + 1},10]`, `[0,${-MAX_PAGE_PX - 1},10,10]`, '{"0":0,"1":0,"2":5,"3":5,"length":4}',
    `[0,0,10,10${" ".repeat(200)}]`,
  ]) assert.equal(parse_page_box(bad), undefined, String(bad).slice(0, 40));
});

test("the module keeps the same cap", () => {
  assert.equal(Number(/MAX_PAGE_PX = (\d+);/.exec(source_of("desertfox-page-box.js"))?.[1]), MAX_PAGE_PX);
});
