import assert from "node:assert/strict";
import { test } from "node:test";
import { create_bundle_host } from "../../src/content/bundle_host.ts";
import { create_relayed_panel } from "../../src/content/whichkey/relayed_panel.ts";
import { STYLE } from "../../src/shared/whichkey/style.ts";
import type { WhichKeyPanel } from "../../src/shared/messages/content.ts";

test("with the status bar up the panel sits 16px above it, and without it the page keeps room for the mode badge", () => {
  assert.match(STYLE, /\.desertfox-whichkey\.bar \{ bottom: 16px; \}/);
  assert.match(STYLE, /\.desertfox-whichkey \{[^}]*bottom: calc\(44px \* var\(--desertfox-font-scale, 1\)\)/);
});

test("the bar flag rides to the bundle in every which-key call", async () => {
  const { follow_which_key } = (await import(`../../src/content/gate.ts?copy=${"bar"}`)) as typeof import("../../src/content/gate.ts");
  const host = create_bundle_host();
  const seen: unknown[] = [];
  host.connect({ request_bundle_: () => Promise.resolve(true), on_idle_: () => {}, hold_first_: () => {}, drop_held_: () => {}, set_mode_: () => {}, show_error_: (message) => assert.fail(message) });
  host.api.register_handler_("whichkey", (args) => void seen.push((args as { bar_on?: boolean }).bar_on));
  follow_which_key(host, { mode: "normal", typed_: ["g"] }, true, 20, undefined, true);
  follow_which_key(host, undefined, undefined, 20, undefined, false);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(seen, [true, false]);
});

test("a relayed draw carries the sender's bar flag to the top frame's panel", () => {
  const shown: boolean[] = [];
  const relayed = create_relayed_panel((_panel, bar_on) => void shown.push(bar_on), () => {});
  const panel = {} as unknown as WhichKeyPanel;
  relayed.draw_({ from_frame: 5, seq: 1, panel, bar_on: true });
  relayed.draw_({ from_frame: 5, seq: 2, panel });
  relayed.show_own_(panel, true);
  assert.deepEqual(shown, [true, false, true]);
});
