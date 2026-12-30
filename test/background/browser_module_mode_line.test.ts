import assert from "node:assert/strict";
import { test } from "node:test";
import { create_mode_without_page } from "../../src/background/browser_module_mode_line.ts";
import type { ModeLineDeps } from "../../src/background/browser_module_mode_line.ts";
import { NEEDS_MODULE, NEEDS_NEWER_MODULE } from "../../src/background/browser_module_call.ts";
import type { CallResult } from "../../src/background/browser_module_call.ts";
import type { ModuleArgs, ModuleHello } from "../../src/shared/browser_module_protocol.ts";
import { hello_of } from "../support/module_hello.ts";

function stubs(options: { hello?: ModuleHello | undefined; answer?: CallResult } = {}) {
  const calls: { kind: string; args: ModuleArgs }[] = [];
  const deps: ModeLineDeps = {
    read_hello: async () => ("hello" in options ? options.hello : hello_of()),
    call: async (kind, args) => (calls.push({ kind, args }), options.answer ?? { ok: true }),
  };
  return { run: create_mode_without_page(deps), calls };
}

test("a typed mode line over the panel asks the module to start that mode on the line's tab", async () => {
  for (const mode of ["caret", "visual", "visual_line", "insert", "ignore"]) {
    const { run, calls } = stubs();
    assert.deepEqual(await run("mode.set", { mode }, 7, true), { ok: true }, mode);
    assert.deepEqual(calls, [{ kind: "mode.start", args: { tab_id: 7, mode } }], mode);
  }
});

test("a typed insert line over the panel starts insert mode, and a key run or an older module does not", async () => {
  const { run, calls } = stubs();
  assert.deepEqual(await run("mode.insert", {}, 7, true), { ok: true });
  assert.deepEqual(calls, [{ kind: "mode.start", args: { tab_id: 7, mode: "insert" } }]);
  assert.equal(await run("mode.insert", {}, 7, false), undefined);
  const older = stubs({ hello: hello_of({ level: 16 }) });
  assert.deepEqual(await older.run("mode.insert", {}, 7, true), { ok: false, message: NEEDS_NEWER_MODULE });
  assert.deepEqual(older.calls, []);
});

test("a run the panel's page did not send, another command, item and normal mode are left to the router, and the module hears nothing", async () => {
  const { run, calls } = stubs();
  assert.equal(await run("mode.set", { mode: "caret" }, 7, false), undefined, "a key or a page cannot send it");
  assert.equal(await run("scroll.lines", { mode: "caret" }, 7, true), undefined);
  for (const mode of ["item", "item_visual", "normal", undefined]) assert.equal(await run("mode.set", { mode }, 7, true), undefined, String(mode));
  assert.deepEqual(calls, []);
});

test("an older module gets the update note, and no module at all leaves the router's own refusal", async () => {
  for (const level of [1, 16]) {
    const { run, calls } = stubs({ hello: hello_of({ level }) });
    assert.deepEqual(await run("mode.set", { mode: "caret" }, 7, true), { ok: false, message: NEEDS_NEWER_MODULE }, `level ${level}`);
    assert.deepEqual(calls, [], "an older module is never sent the kind");
  }
  const none = stubs({ hello: undefined });
  assert.equal(await none.run("mode.set", { mode: "caret" }, 7, true), undefined);
  assert.deepEqual(none.calls, []);
});

test("the visual part being off leaves the router's refusal for caret and visual mode, as for a key, and insert still starts", async () => {
  const no_visual = stubs({ hello: hello_of({ off: ["visual"] }) });
  for (const mode of ["caret", "visual", "visual_line"]) assert.equal(await no_visual.run("mode.set", { mode }, 7, true), undefined, mode);
  assert.deepEqual(no_visual.calls, []);
  assert.deepEqual(await no_visual.run("mode.set", { mode: "insert" }, 7, true), { ok: true });
  const no_commands = stubs({ hello: hello_of({ off: ["commands"] }) });
  assert.equal(await no_commands.run("mode.set", { mode: "insert" }, 7, true), undefined, "a current module with the commands part off is no older module");
  assert.deepEqual(no_commands.calls, []);
});

test("the module's refusal shows its reason, and a lost module leaves the router's refusal", async () => {
  for (const error of ["The tab is no longer selected", "Caret and visual mode do not run on this page"]) {
    const { run } = stubs({ answer: { ok: false, error } });
    assert.deepEqual(await run("mode.set", { mode: "caret" }, 7, true), { ok: false, message: error });
  }
  const gone = stubs({ answer: { ok: false, error: NEEDS_MODULE } });
  assert.equal(await gone.run("mode.set", { mode: "caret" }, 7, true), undefined);
});
