import assert from "node:assert/strict";
import { test } from "node:test";
import { create_module_notice, MODULE_NOTICE_ID, MODULE_NOTICE_TEXT } from "../../src/background/browser_module_notice.ts";
import type { ModuleNoticeDeps } from "../../src/background/browser_module_notice.ts";
import { deliver_toast } from "../../src/background/refusal.ts";
import { MODULE_FEATURES, NEEDED_MODULE_LEVEL } from "../../src/shared/browser_module_levels.ts";
import type { ModulePart } from "../../src/shared/browser_module_levels.ts";
import { status_of_hello } from "../../src/shared/browser_module_protocol.ts";
import type { ModuleStatus } from "../../src/shared/browser_module_protocol.ts";
import { hello_of } from "../support/module_hello.ts";

const matched = (level: number | null, off: ModulePart[] = []): ModuleStatus => status_of_hello(hello_of({ level, off }));
const OLD = (): ModuleStatus => matched(NEEDED_MODULE_LEVEL - 1);

// storage.local as the notice sees it, shared between notice instances as a background restart shares it. Each read and write yields, so two checks that do not wait for each other interleave.
// A `tab` of null is no focused window.
function world({ stored = undefined as unknown, tab = 7 as number | null } = {}) {
  const storage = { value: stored };
  const toasts: { tab_id: number | undefined; id: string; text: string }[] = [];
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  const deps: ModuleNoticeDeps = {
    load: async () => (await turn(), storage.value as { wanted?: unknown } | undefined),
    save: async (memory) => void (await turn(), (storage.value = memory)),
    active_tab: async () => (await turn(), tab ?? undefined),
    show_toast: async (tab_id, id, text) => void toasts.push({ tab_id, id, text }),
  };
  return { storage, toasts, deps, notice: create_module_notice(deps) };
}

test("a matched module below the needed level shows the notice once, stores the needed level first, and toasts on the active tab", async () => {
  const { storage, toasts, notice, deps } = world();
  const order: string[] = [];
  const save = deps.save;
  deps.save = async (memory) => (order.push(`save ${memory.wanted}`), save(memory));
  const show = deps.show_toast;
  deps.show_toast = async (...args) => (order.push("toast"), show(...args));
  await notice.status_changed(OLD());
  assert.deepEqual(toasts, [{ tab_id: 7, id: MODULE_NOTICE_ID, text: MODULE_NOTICE_TEXT }]);
  assert.deepEqual(storage.value, { wanted: NEEDED_MODULE_LEVEL });
  assert.deepEqual(order, [`save ${NEEDED_MODULE_LEVEL}`, "toast"]);
  await notice.status_changed(OLD());
  assert.equal(toasts.length, 1, "the same needed level shows once");
});

test("the notice says some features stay off and names the update command", () => {
  assert.equal(MODULE_NOTICE_TEXT, "The browser module is older than DesertFox needs, so some features stay off. Run :browser_module.update, then restart Firefox.");
});

test("two hellos in a row, with no wait between their checks, show one notice", async () => {
  const { toasts, notice } = world();
  await Promise.all([notice.status_changed(OLD()), notice.status_changed(OLD()), notice.status_changed(matched(1))]);
  assert.equal(toasts.length, 1);
});

test("a late hello gives no notice while waiting, and the first matched read decides", async () => {
  const { toasts, storage, notice } = world();
  await notice.status_changed({ result: "waiting" });
  assert.deepEqual([toasts.length, storage.value], [0, undefined]);
  await notice.status_changed(OLD());
  assert.equal(toasts.length, 1);
});

test("a hello written before every part started neither shows nor hides the notice, since it reads only the level", async () => {
  const every_part = Object.keys(MODULE_FEATURES) as ModulePart[];
  const enough = world();
  await enough.notice.status_changed(matched(NEEDED_MODULE_LEVEL, every_part));
  await enough.notice.status_changed(matched(NEEDED_MODULE_LEVEL, ["devtools"]));
  assert.deepEqual([enough.toasts.length, enough.storage.value], [0, undefined], "parts off are no reason to update");
  const old = world();
  await old.notice.status_changed(matched(NEEDED_MODULE_LEVEL - 1, every_part));
  assert.equal(old.toasts.length, 1, "a level too low shows it with parts off too");
});

test("a background restart reads the stored level and shows nothing again", async () => {
  const first = world();
  await first.notice.status_changed(OLD());
  const restarted = create_module_notice(first.deps);
  await restarted.status_changed(OLD());
  assert.equal(first.toasts.length, 1);
});

test("the setting off gives an undefined status, which shows and stores nothing, and the next matched read finds the stored level", async () => {
  const { toasts, storage, notice } = world();
  await notice.status_changed(undefined);
  assert.deepEqual([toasts.length, storage.value], [0, undefined]);
  await notice.status_changed(OLD());
  await notice.status_changed(undefined);
  await notice.status_changed(OLD());
  assert.equal(toasts.length, 1);
});

test("a module that restarts after a paste with the needed level shows no notice, and neither does a newer one", async () => {
  const { toasts, notice } = world();
  await notice.status_changed(matched(NEEDED_MODULE_LEVEL));
  await notice.status_changed(matched(NEEDED_MODULE_LEVEL + 3));
  assert.equal(toasts.length, 0);
});

test("a mismatch, an invalid hello and a hello with no level each get their own handling", async () => {
  const { toasts, notice } = world();
  await notice.status_changed({ result: "mismatch", module_version: "1", module_v: 0 });
  await notice.status_changed({ result: "invalid", problem: "hello must be a table" });
  assert.equal(toasts.length, 0, "the settings line names those");
  await notice.status_changed(matched(null));
  assert.equal(toasts.length, 1, "a module with no level reads as level 0");
});

test("an extension update that raises the needed level shows one notice and stores the new level", async () => {
  const { toasts, storage, notice } = world({ stored: { wanted: NEEDED_MODULE_LEVEL - 1 } });
  await notice.status_changed(OLD());
  assert.equal(toasts.length, 1);
  assert.deepEqual(storage.value, { wanted: NEEDED_MODULE_LEVEL });
  for (const junk of [{ wanted: "9" }, { wanted: null }, 5, "x"]) {
    const each = world({ stored: junk });
    await each.notice.status_changed(OLD());
    assert.equal(each.toasts.length, 1, JSON.stringify(junk));
  }
});

test("a failed write or toast does not stop the next check", async () => {
  const { deps, toasts } = world();
  let fail = true;
  const save = deps.save;
  deps.save = async (memory) => {
    if (fail) throw new Error("storage full");
    return save(memory);
  };
  const notice = create_module_notice(deps);
  await assert.rejects(notice.status_changed(OLD()));
  fail = false;
  await notice.status_changed(OLD());
  assert.equal(toasts.length, 1);
});

test("with no focused window the notice goes to a desktop notification, and a tab that shows no toast falls back to the bar, then the notification", async () => {
  const paths: string[] = [];
  const channels = (answers: { tab: boolean; bar: boolean }) => ({
    send_to_tab: async () => {
      if (!answers.tab) throw new Error("no content script");
      paths.push("toast");
    },
    show_in_bar: async () => (answers.bar && paths.push("bar"), answers.bar),
    notify: async (refusal: { message: string }) => void paths.push(`notification: ${refusal.message}`),
  });
  for (const [tab, answers, path] of [
    [null, { tab: true, bar: true }, `notification: ${MODULE_NOTICE_TEXT}`],
    [7, { tab: false, bar: true }, "bar"],
    [7, { tab: false, bar: false }, `notification: ${MODULE_NOTICE_TEXT}`],
    [7, { tab: true, bar: true }, "toast"],
  ] as const) {
    paths.length = 0;
    const { deps } = world({ tab });
    deps.show_toast = async (tab_id, id, text, kind) => void (await deliver_toast(channels(answers), tab_id, { id, message: text }, kind));
    await create_module_notice(deps).status_changed(OLD());
    assert.deepEqual(paths, [path], JSON.stringify({ tab, answers }));
  }
});
