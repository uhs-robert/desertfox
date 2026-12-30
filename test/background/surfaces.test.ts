import assert from "node:assert/strict";
import { test } from "node:test";
import { content_handlers } from "../../src/background/content_messages.ts";
import { PANEL_FRAME_ID } from "../../src/background/cmdline_panel.ts";
import { rule_addresses_of, top_frame_address_of } from "../../src/background/page_keymap.ts";
import { command_in_surface, create_surface_rows, own_keys_of, is_surface_frame, is_surface_id, MAX_SURFACE_ID, place_of, surface_frame_of, SURFACE_KINDS_ON, SURFACE_NEVER_COMMANDS, surface_of_frame, surface_route_of, SURFACE_ROUTES } from "../../src/background/surfaces.ts";
import type { SurfaceRoute } from "../../src/background/surfaces.ts";
import { LOCKED_PAGE_ROUTES, MODULE_TO_EXTENSION_KINDS, EXTENSION_TO_MODULE_KINDS, BROWSER_MODULE_PROTOCOL_VERSION as V, validate_message } from "../../src/shared/browser_module_protocol.ts";
import { ADDON_PANEL_KEYS, ADDON_POPUP_KEYS } from "../../src/shared/key_sets.ts";
import type { ContentRequests } from "../../src/shared/messages/map.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import "../../src/background/command_modules.ts";

test("the sidebar panel and the popup are the kinds of surface that are on", () => {
  assert.deepEqual(SURFACE_KINDS_ON, ["sidebar", "popup"]);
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
test("a surface may use only the types that read, write a register, run a key, report its mode and keys or open the line or the key list over the page, and each is one the background serves locked pages", () => {
  const rows = Object.entries(SURFACE_ROUTES);
  const handled = rows.filter(([, route]) => route === "handle").map(([type]) => type);
  assert.deepEqual(handled.sort(), ["bar_state", "find_scan", "mode_changed", "read_hint_selectors", "read_keymap_state", "read_strip_patterns", "register_read", "register_write", "register_yank", "relay", "run"]);
  // The module lists a panel's keys over the page, so no list of keys is ever sent to the panel.
  assert.equal(SURFACE_ROUTES.list_keys, "silent");
  for (const type of handled) assert.equal(LOCKED_PAGE_ROUTES[type as keyof typeof LOCKED_PAGE_ROUTES], "background", type);
  for (const [type, route] of rows) if (LOCKED_PAGE_ROUTES[type as keyof typeof LOCKED_PAGE_ROUTES] === "refused") assert.equal(route, "refuse", type);
});

test("a handled type takes every sender, as a surface's has no frame of the tab", () => {
  const handlers = content_handlers({} as never) as unknown as Record<string, { from: string }>;
  for (const [type, route] of Object.entries(SURFACE_ROUTES)) if (route === "handle") assert.equal(handlers[type]!.from, "any", type);
});

const place = (...invocations: Parameters<typeof place_of>[0]) => place_of(invocations, (id) => registry.get(id), "sidebar");
const place_in_popup = (...invocations: Parameters<typeof place_of>[0]) => place_of(invocations, (id) => registry.get(id), "popup");

// A background command on no list fails here, so whoever adds one says whether a key of another add-on's panel runs it on the tab.
test("every background command is one that walks from a panel, one that never does, or the panel's own insert mode", async () => {
  const { COMMANDS_THAT_WALK } = await import("../support/surface_commands.ts");
  const background = registry.list().filter((command) => command.runs_in === "background").map((command) => command.id);
  assert.deepEqual([...COMMANDS_THAT_WALK, ...SURFACE_NEVER_COMMANDS].sort(), background.sort(), "each background command is on one list, and on one only");
  for (const id of COMMANDS_THAT_WALK) assert.equal(place({ id }), Object.hasOwn(ADDON_PANEL_KEYS, id) ? "surface" : "tab", id);
  for (const id of SURFACE_NEVER_COMMANDS) assert.equal(place({ id }), id === "mode.insert" ? "surface" : undefined, id);
  for (const id of Object.keys(ADDON_PANEL_KEYS)) assert.ok(registry.get(id), id);
});

// The whole set, so a new own key is a choice a reader of this test sees.
test("a panel's own commands are the set, each other content command runs nowhere, and only the copy of the address runs on the tab as another one", () => {
  const content = registry.list().filter((command) => command.runs_in === "content").map((command) => command.id);
  assert.deepEqual(content.filter((id) => Object.hasOwn(ADDON_PANEL_KEYS, id)).sort(), ["caret.find", "caret.move", "cmdline.open", "copy.links", "find.next", "find.open", "find.prev", "help.whichkey", "hint.key", "hint.run", "mode.escape", "mode.normal_once", "mode.pass_next", "mode.set", "page.blur", "page.click", "page.focus_field", "page.focus_input", "page.focus_link", "page.heading", "page.send_key", "register.paste", "scroll.align", "scroll.lines", "scroll.pages", "scroll.pixels", "scroll.to", "vim.edit", "vim.enter", "vim.enter_insert", "vim.find", "vim.move", "vim.operator", "vim.put", "vim.redo", "vim.repeat", "vim.replace", "vim.replace_mode", "vim.search", "vim.undo", "vim.visual", "visual.act", "visual.object"]);
  for (const id of content.filter((each) => !Object.hasOwn(ADDON_PANEL_KEYS, each))) assert.equal(place({ id }), id === "copy.url" ? "tab" : undefined, id);
});

test("an own command whose arg is limited needs a value of the list: a missing one, another one and a value read from a source run nowhere", () => {
  const limited: [string, Record<string, unknown>, Record<string, unknown>[]][] = [
    ["hint.run", { action: "here", filter: "clickable" }, [{}, { action: "here" }, { filter: "links" }, { action: "window", filter: "clickable" }, { action: "delete", filter: "every" }, { action: "prompt", filter: "links" }, { action: "here", filter: "frames" }, { action: "here", filter: "custom", selector: "a" }, { action: "enter_item", filter: "lists" }, { action: "screenshot", filter: "blocks" }, { action: "here", filter: "clickable", text: { from: "current_url" } }]],
    ["mode.set", { mode: "caret" }, [{}, { mode: "item" }, { mode: "item_visual" }]],
    ["visual.act", { action: "yank" }, [{}, { action: "search" }]],
    ["page.click", { selector: "a" }, [{ selector: { from: "clipboard" } }]],
  ];
  for (const [id, own, others] of limited) {
    assert.equal(place({ id, args: own }), "surface", id);
    for (const args of others) assert.equal(place({ id, args }), undefined, JSON.stringify([id, args]));
  }
  for (const id of ["constructor", "toString", "__proto__", "no.such"]) assert.equal(place({ id }), undefined, id);
});

test("a key runs whole in one place or nowhere, the command line and find are the panel's own, and a key that asks for a value runs nowhere", () => {
  for (const args of [{}, { source: "typed" }, { direction: "backward" }]) assert.equal(place({ id: "find.open", args }), "surface", JSON.stringify(args));
  assert.equal(place({ id: "cmdline.open" }), "surface");
  assert.equal(place({ id: "cmdline.open", args: {} }), "surface");
  for (const text of ["set ", "heading ", "tab.move --offset=", "media "]) assert.equal(place({ id: "cmdline.open", args: { text } }), undefined, text);
  assert.equal(place({ id: "cmdline.open", args: { text: { from: "selection" } } }), undefined);
  assert.equal(place({ id: "scroll.lines" }, { id: "pane.focus", args: { region: "page" } }), "surface");
  assert.equal(place({ id: "tab.next" }, { id: "copy.url" }, { id: "pane.focus", args: { region: "page" } }), "tab");
  assert.equal(place({ id: "tab.next" }, { id: "scroll.lines" }), undefined);
  assert.equal(place({ id: "tab.next" }, { id: "macro.play" }), undefined);
  assert.equal(place({ id: "tab.next" }, { id: "mode.insert" }), undefined);
  for (const id of ["tabgroup.add", "open.url", "tab.switch", "scroll.lines", "pane.focus"]) assert.equal(place({ id, prompt: { param: "x" } }), undefined, id);
});

test("a snippet runs nowhere, as it is the user's own code for the page of a tab", async () => {
  const { create_registry } = await import("../../src/shared/registry/index.ts");
  const { create_snippets } = await import("../../src/background/snippets.ts");
  const snippet_registry = create_registry();
  const snippets = create_snippets(snippet_registry, {} as never, {} as never);
  assert.deepEqual(snippets.register([{ id: "app.show", label: "Show", intent: "Shows it.", matches: ["https://*/*"], code: "1" }]), []);
  assert.ok(snippet_registry.get("app.show"));
  for (const kind of ["sidebar", "popup"] as const) assert.equal(place_of([{ id: "app.show" }], (id) => snippet_registry.get(id), kind), undefined, kind);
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

// `is_own_key` reads only the args a key passes, so a default that reads the tab would be filled in on the tab and could draw its text in the panel.
test("no own command has a param default that reads a context source from the tab", () => {
  const reads_tab = (fallback: unknown) => typeof fallback === "object" && fallback !== null && !Array.isArray(fallback) && "from" in fallback;
  for (const id of Object.keys(ADDON_PANEL_KEYS)) {
    for (const param of registry.get(id)?.params ?? []) assert.equal(reads_tab(param.default), false, `${id} ${param.name}`);
  }
});

// The whole set, so a new own key of a popup is a choice a reader of this test sees.
test("a popup's own commands are the panel's less : and the focus moves, and a surface of no known kind gets them", () => {
  assert.deepEqual(Object.keys(ADDON_POPUP_KEYS).sort(), Object.keys(ADDON_PANEL_KEYS).filter((id) => !["cmdline.open", "pane.focus", "pane.focus_side"].includes(id)).sort());
  for (const id of Object.keys(ADDON_POPUP_KEYS).filter((id) => id !== "hint.run")) assert.deepEqual(ADDON_POPUP_KEYS[id], ADDON_PANEL_KEYS[id], id);
  assert.deepEqual(ADDON_POPUP_KEYS["hint.run"]!.action, ADDON_PANEL_KEYS["hint.run"]!.action!.filter((action) => action !== "background"), "no hint pick of a popup opens a background tab");
  assert.deepEqual(ADDON_POPUP_KEYS["hint.run"]!.filter, ADDON_PANEL_KEYS["hint.run"]!.filter);
  assert.equal(own_keys_of("sidebar"), ADDON_PANEL_KEYS);
  assert.equal(own_keys_of("popup"), ADDON_POPUP_KEYS);
  assert.equal(own_keys_of(undefined), ADDON_POPUP_KEYS);
});

test("a key of a popup runs on the popup or nowhere: no walk to the tab, no :, no pane focus, and find and hints stay, but no hint pick opens a background tab", () => {
  for (const id of ["tab.next", "tab.close", "tabgroup.add", "copy.url", "open.url", "bookmark.add"]) assert.equal(place_in_popup({ id }), undefined, id);
  for (const invocation of [{ id: "cmdline.open" }, { id: "cmdline.open", args: { text: "" } }, { id: "pane.focus", args: { region: "page" } }, { id: "pane.focus_side" }]) assert.equal(place_in_popup(invocation), undefined, JSON.stringify(invocation));
  for (const invocation of [{ id: "find.open" }, { id: "find.open", args: { direction: "backward" } }, { id: "find.next" }, { id: "scroll.lines" }, { id: "hint.run", args: { action: "here", filter: "clickable" } }, { id: "mode.insert" }, { id: "help.whichkey" }]) assert.equal(place_in_popup(invocation), "surface", JSON.stringify(invocation));
  assert.equal(place_in_popup({ id: "hint.run", args: { action: "background", filter: "clickable" } }), undefined, "F and ;B");
  assert.equal(place_in_popup({ id: "scroll.lines" }, { id: "tab.next" }), undefined, "never half");
  assert.equal(place_of([{ id: "tab.next" }], (id) => registry.get(id), undefined), undefined, "no kind, no walk");
});
