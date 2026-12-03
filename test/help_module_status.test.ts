import assert from "node:assert/strict";
import { test } from "node:test";
import { module_status_text } from "../src/help/settings_model.ts";
import { MODULE_LEVEL, NEEDED_MODULE_LEVEL } from "../src/shared/browser_module_levels.ts";
import type { ModulePart } from "../src/shared/browser_module_levels.ts";
import type { ModuleStatus } from "../src/shared/browser_module_protocol.ts";

test("the settings page names each result of the module handshake", () => {
  assert.equal(module_status_text(undefined), "");
  assert.match(module_status_text({ result: "waiting" }), /No module is connected\. Run :browser_module\.install\./);
  assert.match(module_status_text({ result: "mismatch", module_version: "0.3", module_v: 2 }), /version 2.*stays idle\. Update DesertFox\.$/);
  assert.match(module_status_text({ result: "mismatch", module_version: "0.3", module_v: 0 }), /version 0.*stays idle\. Run :browser_module\.update, then restart Firefox\.$/);
  assert.match(module_status_text({ result: "invalid", problem: "hello is too large" }), /hello is too large/);
});

test("the line of a matched module names its level, the needed level and the parts other than the bar that do not run", () => {
  const matched = (level: number | undefined, off: ModulePart[] = []): ModuleStatus => ({ result: "matched", module_version: "0.3", module_v: 1, ...(level !== undefined && { level }), ...(off.length > 0 && { off }) });
  const needed = NEEDED_MODULE_LEVEL;
  const update = "Run :browser_module.update, then restart Firefox.";
  const too_low = `The module (level ${needed - 1}) is connected, but DesertFox needs level ${needed} for some features. ${update}`;
  const no_level = `The module is connected, but it states no level, so most of its features stay off. ${update}`;
  assert.equal(module_status_text(matched(needed)), `The module (level ${needed}) is connected.`);
  assert.equal(module_status_text(matched(needed + 1)), `The module (level ${needed + 1}) is connected.`);
  assert.equal(module_status_text(matched(needed, ["statusbar"])), `The module (level ${needed}) is connected.`, "the bar alone is no fault");
  assert.equal(module_status_text(matched(needed - 1)), too_low);
  assert.equal(module_status_text(matched(undefined)), no_level);
  assert.equal(module_status_text(matched(needed, ["devtools", "statusbar", "whichkey"])), `The module (level ${needed}) is connected. These parts do not run: devtools, whichkey. Restart Firefox. If they stay off, run :browser_module.update and restart again.`);
  assert.equal(module_status_text(matched(MODULE_LEVEL + 1, ["panes"])), `The module (level ${MODULE_LEVEL + 1}) is connected. These parts do not run: panes. Restart Firefox. If they stay off, update DesertFox and restart again.`, "the update page refuses a newer module");
  assert.equal(module_status_text(matched(needed - 1, ["panes"])), `${too_low} These parts do not run: panes.`);
  assert.equal(module_status_text(matched(undefined, ["panes", "statusbar"])), `${no_level} These parts do not run: panes.`);
  assert.equal(module_status_text(matched(needed - 1, ["statusbar"])), too_low);
});
