import assert from "node:assert/strict";
import { test } from "node:test";

const fake_window: Record<string, unknown> = {};
Object.assign(globalThis, { window: fake_window, document: { activeElement: null, hasFocus: () => true } });

const { mode_set } = await import("../../src/content/handlers/mode.ts");
const { page_mode } = await import("../../src/content/page_mode.ts");
const { bundles } = await import("../../src/content/bundles.ts");
// caret.js never loads here, so the mode change stays pending, as when the bundle fails to load.
bundles.connect({ request_bundle_: () => new Promise<boolean>(() => {}), on_idle_: () => {}, hold_first_: () => {}, drop_held_: () => {}, set_mode_: page_mode.set_mode_, show_error_: () => {} });

test("the v and gV argument raises the keep flag, and any other mode.set lowers it again", () => {
  void mode_set.run({ mode: "caret", keep: "selection" } as never, false);
  assert.equal((bundles.api as { keep_selection_?: string }).keep_selection_, "selection");
  void mode_set.run({ mode: "caret" } as never, false);
  assert.ok(!(bundles.api as { keep_selection_?: string }).keep_selection_, ":mode caret after a v whose bundle never entered leaves no flag");
  void mode_set.run({ mode: "caret", keep: "selection" } as never, false);
  void mode_set.run({ mode: "visual" } as never, false);
  assert.ok(!(bundles.api as { keep_selection_?: string }).keep_selection_);
});
