import assert from "node:assert/strict";
import { test } from "node:test";
import { content_handlers } from "../../src/background/content_messages.ts";
import { PANEL_FRAME_ID } from "../../src/background/cmdline_panel.ts";
import { rule_addresses_of, top_frame_address_of } from "../../src/background/page_keymap.ts";
import { command_in_surface, create_surface_rows, is_surface_frame, is_surface_id, MAX_SURFACE_ID, refused_in_surface, surface_frame_of, SURFACE_KINDS_ON, surface_of_frame, surface_route_of, SURFACE_ROUTES, SURFACE_REFUSED_COMMANDS } from "../../src/background/surfaces.ts";
import type { SurfaceRoute } from "../../src/background/surfaces.ts";
import { LOCKED_PAGE_ROUTES, MODULE_TO_EXTENSION_KINDS, EXTENSION_TO_MODULE_KINDS, BROWSER_MODULE_PROTOCOL_VERSION as V, validate_message } from "../../src/shared/browser_module_protocol.ts";
import type { ContentRequests } from "../../src/shared/messages/map.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import "../../src/background/command_modules.ts";

test("the sidebar panel is the one kind of surface that is on", () => {
  assert.deepEqual(SURFACE_KINDS_ON, ["sidebar"]);
});

const memory_rows = () => {
  const data = new Map<string, unknown>();
  return create_surface_rows({
    get: async (key: string) => (data.has(key) ? { [key]: structuredClone(data.get(key)) } : {}),
    set: async (items: Record<string, unknown>) => Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
    remove: async (keys: string | string[]) => [keys].flat().forEach((key) => data.delete(key)),
  } as never);
};

test("a document that chrome attached before the live one, or before one that left, never becomes the live one", async () => {
  const rows = memory_rows();
  const enter = (document_id: number) => rows.enter(42, { kind: "sidebar", document_id, window_id: 1 });
  assert.equal((await enter(6)).ok, true);
  assert.deepEqual(await enter(5), { ok: false, changed: false });
  assert.equal(await rows.live_document_of(42), 6, "the live document stays");
  await rows.leave(42, 6);
  assert.equal((await enter(5)).ok, false, "a late call of an older document, once no document is live");
  assert.equal((await enter(7)).ok, true);
});

test("40 panels that show one after the other, each with its word that it went, never use up the rows", async () => {
  const rows = memory_rows();
  for (let show = 1; show <= 40; show++) {
    assert.equal((await rows.enter(show, { kind: "sidebar", document_id: show, window_id: 1 })).ok, true, String(show));
    await rows.leave(show, show);
  }
});

test("a panel runs insert mode as its own mode and copies the tab's address in the background, goes to the other split pane by the module, and every other command is as it is", () => {
  assert.deepEqual(command_in_surface({ id: "mode.insert" }), { id: "mode.set", args: { mode: "insert" } });
  for (const format of ["plain", "canonical", "markdown", "org", "short"]) assert.deepEqual(command_in_surface({ id: "copy.url", args: { format } }), { id: "copy.page", args: { format } });
  assert.deepEqual(command_in_surface({ id: "tab.split_other" }), { id: "pane.focus", args: { region: "split" } });
  for (const id of ["scroll.lines", "copy.links", "tab.next", "mode.set"]) assert.equal(command_in_surface({ id, args: { a: 1 } }), undefined);
});

test("a surface's frame id is below every frame of a tab and the command line panel's, and leads back to it", () => {
  for (const surface of [1, 2, 42, 2 ** 31, 2 ** 32 + 5, MAX_SURFACE_ID - 1, MAX_SURFACE_ID]) {
    const frame_id = surface_frame_of(surface);
    assert.ok(Number.isSafeInteger(frame_id) && frame_id < PANEL_FRAME_ID, String(surface));
    assert.equal(is_surface_frame(frame_id), true);
    assert.equal(surface_of_frame(frame_id), surface);
  }
  assert.notEqual(surface_frame_of(MAX_SURFACE_ID), surface_frame_of(MAX_SURFACE_ID - 1));
  for (const frame_id of [undefined, PANEL_FRAME_ID, 0, 1, 2 ** 40, -2.5, Number.NaN, Number.NEGATIVE_INFINITY]) assert.equal(is_surface_frame(frame_id), false, String(frame_id));
  for (const id of [0, -1, 1.5, MAX_SURFACE_ID + 1, 2 ** 60, "42", undefined]) assert.equal(is_surface_id(id), false, String(id));
  // -2 takes the surface route and names no surface, so a send to it can only fail.
  assert.deepEqual([is_surface_frame(-2), surface_of_frame(-2)], [true, undefined]);
});

test("every message type a page can send has a row of its own, and one with no row does not compile and is refused", () => {
  const handled = Object.keys(content_handlers({} as never)).sort();
  assert.deepEqual(Object.keys(SURFACE_ROUTES).sort(), handled);
  assert.deepEqual(Object.keys(LOCKED_PAGE_ROUTES).sort(), handled);
  // @ts-expect-error a new type has no row in the table
  void (SURFACE_ROUTES satisfies Record<keyof ContentRequests | "a_new_type", SurfaceRoute>);
  for (const type of ["a_new_type", "toString", "__proto__", undefined, 5]) assert.equal(surface_route_of(type), "refuse", String(type));
});

// The whole list, so a new handled type is a choice a reader of this test sees.
test("a surface may use only the types that read, write a register, run a key or open a line, and each is one the background serves locked pages", () => {
  const rows = Object.entries(SURFACE_ROUTES);
  const handled = rows.filter(([, route]) => route === "handle").map(([type]) => type);
  assert.deepEqual(handled.sort(), ["find_scan", "issue_cmdline_ticket", "list_keys", "read_hint_selectors", "read_keymap_state", "read_strip_patterns", "register_read", "register_write", "register_yank", "run"]);
  for (const type of handled) assert.equal(LOCKED_PAGE_ROUTES[type as keyof typeof LOCKED_PAGE_ROUTES], "background", type);
  for (const [type, route] of rows) if (LOCKED_PAGE_ROUTES[type as keyof typeof LOCKED_PAGE_ROUTES] === "refused") assert.equal(route, "refuse", type);
});

test("a handled type takes every sender, as a surface's has no frame of the tab", () => {
  const handlers = content_handlers({} as never) as unknown as Record<string, { from: string }>;
  for (const [type, route] of Object.entries(SURFACE_ROUTES)) if (route === "handle") assert.equal(handlers[type]!.from, "any", type);
});

// The whole list of what runs. A command that is on neither list fails here, so a new one is never run from a surface by default.
test("every command is one a surface may run or one it is refused", async () => {
  const { COMMANDS_A_SURFACE_RUNS } = await import("../support/surface_commands.ts");
  const refused = registry.list().filter((command) => refused_in_surface(command)).map((command) => command.id);
  assert.deepEqual(refused.sort(), [...SURFACE_REFUSED_COMMANDS].sort(), "each refused id is a real command");
  assert.deepEqual(registry.list().filter((command) => !refused_in_surface(command)).map((command) => command.id).sort(), [...COMMANDS_A_SURFACE_RUNS].sort());
});

test("a panel may not list the registers, which its add-on can read there, or start a tab range, which it does not end", () => {
  for (const id of ["register.list", "tab.visual_enter"]) assert.equal(refused_in_surface(registry.get(id)!), true, id);
});

test("a snippet is refused, as it runs in the page of the tab", async () => {
  const { create_registry } = await import("../../src/shared/registry/index.ts");
  const { create_snippets } = await import("../../src/background/snippets.ts");
  const snippet_registry = create_registry();
  const snippets = create_snippets(snippet_registry, {} as never, {} as never);
  assert.deepEqual(snippets.register([{ id: "app.show", label: "Show", intent: "Shows it.", matches: ["https://*/*"], code: "1" }]), []);
  assert.equal(refused_in_surface(snippet_registry.get("app.show")!), true);
});

test("site rows match a surface by its own address, never by the tab its window shows", () => {
  const sender = { frameId: -44, url: "moz-extension://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/", tab: { url: "https://example.org/" } };
  assert.deepEqual(rule_addresses_of(sender), [sender.url]);
  assert.equal(top_frame_address_of(sender), sender.url);
});

// The arg lists of the kinds before surfaces, as an older module and an older extension hold them.
test("an older reader drops the surface args and keeps the rest of the message", () => {
  const before = {
    page_call: { tab_id: "int", document_id: "int", message: "text", addon: "optional_int" },
    page_gone: { tab_id: "int", document_id: "int" },
    page_push: { tab_id: "int", document_id: "optional_int", message: "text" },
  } as const;
  const now = { ...MODULE_TO_EXTENSION_KINDS, ...EXTENSION_TO_MODULE_KINDS };
  const sent = {
    page_call: { tab_id: 7, document_id: 1, message: "{}", addon: 1, surface: 42, surface_kind: 1, surface_private: 0, address: "moz-extension://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/" },
    page_gone: { tab_id: -1, document_id: 1, surface: 42 },
    page_push: { tab_id: -1, document_id: 1, message: "{}", surface: 42 },
  } as const;
  for (const kind of ["page_call", "page_gone", "page_push"] as const) {
    const message = { v: V, id: "m1", kind, args: sent[kind] };
    const read_by = (args: Record<string, string>) => {
      const checked = validate_message(message, { ...now, [kind]: { ...now[kind]!, args: args as never } });
      assert.ok(checked.ok, kind);
      return (checked.value as { args: unknown }).args;
    };
    assert.deepEqual(read_by(before[kind]), Object.fromEntries(Object.entries(sent[kind]).filter(([name]) => name in before[kind])));
    assert.deepEqual(read_by(now[kind]!.args as Record<string, string>), sent[kind]);
    // An older sender leaves every surface arg out.
    assert.ok(validate_message({ ...message, args: Object.fromEntries(Object.entries(sent[kind]).filter(([name]) => name in before[kind])) }, now).ok, kind);
  }
});
