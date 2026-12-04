import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { focus_keys_of_keymap } from "../../src/background/browser_module.ts";
import { browser_module_call } from "../../src/background/browser_module_call.ts";
import type { CallResult } from "../../src/background/browser_module_call.ts";
import { compile_config } from "../../src/background/compile.ts";
import { BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATUS_STORAGE_KEY, EXTENSION_TO_MODULE_KINDS, SIDEBAR_PANELS, validate_message } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids, scope_tree_of } from "../../src/shared/browser_module_scope.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";
import type { CommandContext } from "../../src/shared/command.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { print_command } from "../../src/shared/registry/print_command.ts";
import { source_of } from "../browser_module/fake_firefox.ts";
import { hello_of, hello_with } from "../support/module_hello.ts";

const ctx: CommandContext = { tab_id: 1, window_id: 1, frame_id: 0, mode: "normal" };

// Runs the command against a module that gives `answer`: the calls it made and its refusal, if any.
async function run_with(answer: CallResult, id: string, args: Record<string, unknown> = {}): Promise<{ sent: string[]; refusal?: string }> {
  const saved_call = browser_module_call.call;
  const sent: string[] = [];
  browser_module_call.call = async (kind, call_args) => (sent.push(`${kind} ${JSON.stringify(call_args)}`), answer);
  try {
    await registry.get(id)!.run!(ctx, args as never);
    return { sent };
  } catch (error) {
    assert.ok(error instanceof RuntimeRefusal, String(error));
    return { sent, refusal: error.message };
  } finally {
    browser_module_call.call = saved_call;
  }
}

test("the panel commands send a panel name or nothing", async () => {
  for (const panel of SIDEBAR_PANELS) {
    assert.deepEqual(await run_with({ ok: true }, "sidebar_panel.toggle", { panel }), { sent: [`sidebar_panel.toggle {"panel":"${panel}"}`] });
    assert.ok(validate_message({ v: 1, id: "m1", kind: "sidebar_panel.toggle", args: { panel } }, EXTENSION_TO_MODULE_KINDS).ok);
  }
  assert.deepEqual(await run_with({ ok: true }, "sidebar_panel.close"), { sent: ["sidebar_panel.close {}"] });
});

test("an older module's refusal of the kind asks for a newer one, and any other refusal shows as it is", async () => {
  const older = { ok: false, error: validate_message({ v: 1, id: "m1", kind: "sidebar_panel.toggle", args: {} }, {}) } as const;
  assert.equal(!older.error.ok && older.error.problem, "the kind is not on the allow list");
  for (const error of ["the kind is not on the allow list", "no handler for this kind"]) {
    assert.ok(source_of("desertfox-browser.js").includes(`"${error}"`), `the module no longer answers "${error}"`);
    for (const id of ["sidebar_panel.toggle", "sidebar_panel.close"]) assert.equal((await run_with({ ok: false, error }, id, { panel: "history" })).refusal, "Needs a newer browser module. Run :browser_module.update, then restart Firefox");
  }
  for (const error of ["Needs the browser module", "The open tabs panel is off in Firefox"]) assert.equal((await run_with({ ok: false, error }, "sidebar_panel.toggle", { panel: "open_tabs" })).refusal, error);
});

test("the E keys reach locked pages and the sidebar, and each leaves the focus where its command put it", () => {
  const real_check = (id: string, args: Record<string, unknown> | undefined) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  };
  const { compiled } = compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, default_site_rows: [], get_command: (id) => registry.get(id), enum_sources: {} });
  const tree = scope_tree_of(compiled, locked_page_command_ids(registry.list()), real_check);
  const keys = ["b", "h", "s", "o", "a", "e", "E", "x"];
  assert.deepEqual((tree.children["E"] as { children: object }).children, Object.fromEntries(keys.map((key) => [key, "forward"])));
  const focus_keys = focus_keys_of_keymap(compiled, tree);
  assert.deepEqual(focus_keys.filter((path) => path.startsWith("E ")).sort(), keys.map((key) => `E ${key}`).sort());
});

const BITWARDEN = "{446900e4-71c2-419f-a6a7-df9c091e268b}";

// Runs the command with a module status and hello in the session store.
async function run_addon(panel: string, status: unknown, hello: unknown, answer: CallResult = { ok: true }): Promise<{ sent: string[]; refusal?: string }> {
  const globals = globalThis as { browser?: unknown };
  const saved_browser = globals.browser;
  const stored: Record<string, unknown> = { [BROWSER_MODULE_STATUS_STORAGE_KEY]: status, [BROWSER_MODULE_HELLO_STORAGE_KEY]: hello };
  globals.browser = { storage: { session: { get: async (key: string) => (stored[key] === undefined ? {} : { [key]: stored[key] }) } } };
  try {
    return await run_with(answer, "sidebar_panel.toggle", { panel });
  } finally {
    globals.browser = saved_browser;
  }
}

test("an add-on id goes to the add-on kind, only to a module whose hello says addon_panels", async () => {
  const matched = { result: "matched" };
  for (const id of [BITWARDEN, "name@example.org"]) {
    assert.deepEqual(await run_addon(id, matched, hello_of()), { sent: [`sidebar_panel.toggle_addon {"addon":"${id}"}`] }, id);
    assert.ok(validate_message({ v: 1, id: "m1", kind: "sidebar_panel.toggle_addon", args: { addon: id } }, EXTENSION_TO_MODULE_KINDS).ok);
  }
  assert.deepEqual(await run_addon(BITWARDEN, matched, hello_of({ level: 6 })), { sent: [], refusal: "Needs a newer browser module. Run :browser_module.update, then restart Firefox" });
  assert.deepEqual(await run_addon(BITWARDEN, matched, hello_with("sidebar")), { sent: [], refusal: "Needs a newer browser module. Run :browser_module.update, then restart Firefox" });
  assert.deepEqual(await run_addon(BITWARDEN, undefined, undefined), { sent: [], refusal: "Needs the browser module" });
  assert.equal((await run_addon(BITWARDEN, matched, hello_of(), { ok: false, error: "No sidebar panel of that add-on in this window" })).refusal, "No sidebar panel of that add-on in this window");
});

test("the panel param takes a built-in word, a brace id and a name@domain id, and nothing else", () => {
  const command = registry.get("sidebar_panel.toggle")!;
  for (const panel of [...SIDEBAR_PANELS, BITWARDEN, "name@example.org", "@example", "a.b-c_d@e.f"]) assert.equal(check_args(command, { panel }).ok, true, panel);
  for (const panel of ["viewHistorySidebar", "Bitwarden", "", "{not-a-guid}", "x@", "a b@c", "bookmarks ", `${"a".repeat(130)}@example`]) assert.equal(check_args(command, { panel }).ok, false, panel);
});

test("EE opens the line with the command and a space, ready to complete the panel", () => {
  const command = registry.get("sidebar_panel.toggle")!;
  assert.equal(print_command(command, {}, { open_param: "panel" }), "sidebar_panel.toggle ");
  const row = DEFAULT_KEYMAP.normal!["EE"] as { id: string; prompt?: { param: string } };
  assert.deepEqual([row.id, row.prompt], ["sidebar_panel.toggle", { param: "panel" }]);
});
