import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_ADDON_PANEL_TITLE_CHARS, MAX_ADDON_PANELS, MAX_ADDON_PANELS_BYTES, parse_addon_panels } from "../../src/shared/browser_module_addon_panels.ts";

const BITWARDEN = "{446900e4-71c2-419f-a6a7-df9c091e268b}";

test("a row shows the cleaned title and inserts the id, and the id stands in for an empty title", () => {
  const value = JSON.stringify([{ id: BITWARDEN, title: " Bit\u0000warden\n‮ vault " }, { id: "a@b", title: "" }, { id: "t@b", title: "x".repeat(300) }]);
  const rows = parse_addon_panels(value)!;
  assert.deepEqual(rows[0], { name: "Bit warden vault", insert: BITWARDEN, description: BITWARDEN });
  assert.equal(rows[1]!.name, "a@b");
  assert.equal(rows[2]!.name.length, MAX_ADDON_PANEL_TITLE_CHARS);
});

test("an entry with no add-on id shape, a repeated id or a title that is not text is skipped, and the module's own text is never an id", () => {
  const value = JSON.stringify([{ id: "viewHistorySidebar", title: "h" }, { id: BITWARDEN }, { id: 5, title: "n" }, [BITWARDEN, "t"], null, "junk", { id: "ok@x", title: "one" }, { id: "ok@x", title: "two" }, { id: "x@y\n", title: "nl" }]);
  assert.deepEqual(parse_addon_panels(value)?.map((row) => row.insert), ["ok@x"]);
});

test("a reply that is not a list, not JSON, missing or over the byte cap is refused whole, and only the first rows are kept", () => {
  for (const bad of [undefined, "", "{", "{}", "3", JSON.stringify([{ id: "a@b", title: "x".repeat(MAX_ADDON_PANELS_BYTES) }])]) assert.equal(parse_addon_panels(bad), undefined, String(bad).slice(0, 20));
  const many = JSON.stringify(Array.from({ length: MAX_ADDON_PANELS + 20 }, (_, index) => ({ id: `a${index}@x`, title: "t" })));
  assert.equal(parse_addon_panels(many)?.length, MAX_ADDON_PANELS);
});

test("a lone surrogate in a title is stripped", () => {
  const rows = parse_addon_panels(JSON.stringify([{ id: "a@b", title: "x\ud800y\udc00z" }]))!;
  assert.equal(rows[0]!.name, "x y z");
});
