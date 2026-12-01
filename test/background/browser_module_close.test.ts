import assert from "node:assert/strict";
import { test } from "node:test";
import { create_tab_close_handlers } from "../../src/background/browser_module_close.ts";
import { create_last_tab } from "../../src/background/last_tab.ts";
import type { ModuleArgs } from "../../src/shared/browser_module_protocol.ts";
import { held_close } from "../support/held_close.ts";

// Window 4 shows tab 7 and hides tab 8, and window 5 is private with tab 9. The last tab rule is the real one.
function make({ switch_fails = false, remove = async (_tab_id: number): Promise<void> => undefined } = {}) {
  const log: string[] = [];
  const open = new Map([
    [7, { window_id: 4, incognito: false }],
    [9, { window_id: 5, incognito: true }],
  ]);
  const { before_close } = create_last_tab({
    tabs_of: async (window_id) => {
      log.push(`read window ${window_id}`);
      return [
        { id: 7, active: true, hidden: false, pinned: false },
        { id: 8, active: false, hidden: true, pinned: false },
      ];
    },
    show_another: async (window_id, closing) => {
      if (switch_fails) throw new Error("the switch failed");
      log.push(`show another in ${window_id} for ${closing.join(",")}`);
      return true;
    },
    close_ended: async () => undefined,
  });
  const handlers = create_tab_close_handlers({
    read_tab: async (tab_id) => open.get(tab_id),
    before_close,
    remove: (tab_id) => {
      log.push(`remove ${tab_id}`);
      return remove(tab_id);
    },
  });
  const ask = (args: ModuleArgs) => handlers["tab_close.ask"](args);
  return { ask, log };
}

test("the ask shows another workspace in the tab's own window, then removes the tab", async () => {
  const { ask, log } = make();
  await ask({ tab_id: 7 });
  assert.deepEqual(log, ["read window 4", "show another in 4 for 7", "remove 7"]);
});

test("a tab id that is no whole number is refused, and nothing is read or closed", async () => {
  for (const tab_id of [undefined, "7", 7.5, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
    const { ask, log } = make();
    await assert.rejects(ask({ tab_id } as ModuleArgs), /No tab to close/, String(tab_id));
    assert.deepEqual(log, [], String(tab_id));
  }
});

test("a window or an address beside the id is never read", async () => {
  const { ask, log } = make();
  await ask({ tab_id: 7, window_id: 99, url: "https://example.org/" });
  assert.deepEqual(log, ["read window 4", "show another in 4 for 7", "remove 7"]);
});

test("a tab that is gone is an ok that closes nothing, and a private tab is refused", async () => {
  const gone = make();
  await gone.ask({ tab_id: 70 });
  assert.deepEqual(gone.log, []);
  const private_tab = make();
  await assert.rejects(private_tab.ask({ tab_id: 9 }), /private windows/);
  assert.deepEqual(private_tab.log, []);
});

test("a switch that fails closes nothing and fails the ask", async () => {
  const { ask, log } = make({ switch_fails: true });
  await assert.rejects(ask({ tab_id: 7 }), /the switch failed/);
  assert.deepEqual(log, ["read window 4"]);
});

test("the ask answers while the page asks whether to leave, and a second ask then removes nothing", { timeout: 5000 }, async () => {
  const held = held_close();
  const { ask, log } = make({ remove: held.run });
  await ask({ tab_id: 7 });
  await ask({ tab_id: 7 });
  assert.deepEqual(log.filter((line) => line.startsWith("remove")), ["remove 7"], "a second remove answers the page's question for the user");
  held.resolve();
  await new Promise((done) => setImmediate(done));
  await ask({ tab_id: 7 });
  assert.equal(log.filter((line) => line.startsWith("remove")).length, 2, "a tab that stayed cannot close again");
});

test("a remove that Firefox refuses after the answer is logged and frees the id", async () => {
  const warn = console.warn;
  const warned: unknown[] = [];
  console.warn = (...parts: unknown[]) => void warned.push(parts[0]);
  try {
    const { ask, log } = make({ remove: async () => Promise.reject(new Error("no such tab")) });
    await ask({ tab_id: 7 });
    await new Promise((done) => setImmediate(done));
    await ask({ tab_id: 7 });
    await new Promise((done) => setImmediate(done));
    assert.equal(log.filter((line) => line === "remove 7").length, 2);
    assert.equal(warned.length, 2);
  } finally {
    console.warn = warn;
  }
});
