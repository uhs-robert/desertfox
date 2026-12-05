import assert from "node:assert/strict";
import { test } from "node:test";
import { read_addon_panels } from "../../src/background/browser_module_addon_panels.ts";
import { NEEDS_NEWER_MODULE } from "../../src/background/browser_module_call.ts";
import type { AddonPanelDeps } from "../../src/background/browser_module_addon_panels.ts";
import type { CallResult } from "../../src/background/browser_module_call.ts";
import { hello_of } from "../support/module_hello.ts";

const BITWARDEN = "{446900e4-71c2-419f-a6a7-df9c091e268b}";
const deps = (patch: Partial<AddonPanelDeps> & { answer?: CallResult } = {}): AddonPanelDeps => ({
  call: async () => patch.answer ?? { ok: true, value: JSON.stringify([{ id: BITWARDEN, title: "Bitwarden" }]) },
  is_matched: async () => true,
  read_hello: async () => hello_of(),
  ...patch,
});
const note = (name: string) => [{ name, description: "", muted: true }];

test("the list offers each add-on by title and id, and says why it is empty when it is", async () => {
  assert.deepEqual(await read_addon_panels(deps()), [{ name: "Bitwarden", insert: BITWARDEN, description: BITWARDEN }]);
  assert.deepEqual(await read_addon_panels(deps({ is_matched: async () => false })), note("Needs the browser module"));
  assert.deepEqual(await read_addon_panels(deps({ read_hello: async () => hello_of({ level: 6 }) })), note(NEEDS_NEWER_MODULE));
  assert.deepEqual(await read_addon_panels(deps({ read_hello: async () => undefined })), note(NEEDS_NEWER_MODULE));
  assert.deepEqual(await read_addon_panels(deps({ answer: { ok: false, error: "This window has no sidebar" } })), note("This window has no sidebar"));
  assert.deepEqual(await read_addon_panels(deps({ answer: { ok: true, value: "{" } })), note("The browser module sent a list that cannot be read"));
  assert.deepEqual(await read_addon_panels(deps({ answer: { ok: true, value: "[]" } })), note("No add-on has a sidebar panel in this window"));
});

test("an older module is not asked for the list", async () => {
  const asked: string[] = [];
  await read_addon_panels(deps({ read_hello: async () => hello_of({ level: 6 }), call: async (kind) => (asked.push(kind), { ok: true }) }));
  assert.deepEqual(asked, []);
});
