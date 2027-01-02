import assert from "node:assert/strict";
import { test } from "node:test";
import { checkbox_in } from "../src/content/item_act/checkbox.ts";
import { create_match_target } from "../src/content/caret/match_target.ts";
import { toggle_media_in } from "../src/content/item_act/media.ts";
import { fold_control_in, toggle_control_in } from "../src/content/item_act/fold.ts";

// An item of fake elements. A selector matches the elements whose `kind` it names, and `shown` stands for the visibility rule.
type Fake = { name: string; kind: string; shown: boolean; label?: boolean };
const shown_box = (name: string, kind: string): Fake => ({ name, kind, shown: true });
const item_of = (elements: Fake[], own?: Fake) =>
  ({
    matches: (selector: string) => !!own && selector.includes(own.kind),
    name: own?.name,
    checkVisibility: () => own?.shown ?? true,
    getClientRects: () => (own?.shown === false ? [] : [{}]),
    querySelectorAll: (selector: string) =>
      elements
        .filter((element) => selector.includes(element.kind))
        .map((element) => ({ matches: () => true, name: element.name, checkVisibility: () => element.shown, getClientRects: () => (element.shown ? [{}] : []), labels: element.label === undefined ? [] : [{ name: `${element.name} label`, checkVisibility: () => element.label, getClientRects: () => (element.label ? [{}] : []) }] })),
  }) as unknown as Element;
const name_of = (element: Element | undefined) => (element as unknown as { name: string } | undefined)?.name;

test("a shown native checkbox comes before a role checkbox, even one earlier in the item", () => {
  const item = item_of([shown_box("aria", 'role="checkbox"'), shown_box("native", 'type="checkbox"')]);
  assert.equal(name_of(checkbox_in(item)), "native");
});

test("with no native checkbox the first shown role checkbox is taken", () => {
  const item = item_of([{ name: "hidden aria", kind: 'role="checkbox"', shown: false }, shown_box("aria", 'role="checkbox"')]);
  assert.equal(name_of(checkbox_in(item)), "aria");
});

test("a role=switch is a checkbox when no checkbox shows, and a native checkbox still comes first", () => {
  assert.equal(name_of(checkbox_in(item_of([shown_box("switch", 'role="switch"')]))), "switch");
  assert.equal(name_of(checkbox_in(item_of([shown_box("switch", 'role="switch"'), shown_box("native", 'type="checkbox"')]))), "native");
});

test("the role step leaves out controls with aria-pressed, and a target still replaces the search", () => {
  const selectors: string[] = [];
  const item = { matches: () => false, querySelectorAll: (selector: string) => (selectors.push(selector), []) } as unknown as Element;
  checkbox_in(item);
  assert.ok(selectors.some((selector) => selector.includes("role=\"switch\"") && selector.includes(":not([aria-pressed])")));
  selectors.length = 0;
  checkbox_in(item, ".star");
  assert.deepEqual(selectors, [".star"]);
});

test("a hidden native checkbox is skipped, and an item with none shown has no checkbox", () => {
  const item = item_of([{ name: "hidden", kind: 'type="checkbox"', shown: false }]);
  assert.equal(checkbox_in(item), undefined);
});

test("a target selector replaces the search", () => {
  const item = item_of([shown_box("native", 'type="checkbox"'), shown_box("star", ".star")]);
  assert.equal(name_of(checkbox_in(item, ".star")), "star");
  assert.equal(checkbox_in(item, ".missing"), undefined);
});

test("with no checkbox, the first shown summary of a details is the fold control, before an aria-expanded control", () => {
  const item = item_of([shown_box("aria", "[aria-expanded]"), { name: "hidden summary", kind: "details > summary", shown: false }, shown_box("summary", "details > summary")]);
  assert.equal(checkbox_in(item), undefined);
  assert.equal(name_of(fold_control_in(item)), "summary");
});

test("with no summary the first shown aria-expanded control is the fold control", () => {
  const item = item_of([{ name: "hidden", kind: "[aria-expanded]", shown: false }, shown_box("aria", "[aria-expanded]")]);
  assert.equal(name_of(fold_control_in(item)), "aria");
});

test("an item with no checkbox and no fold control has nothing to toggle", () => {
  assert.equal(fold_control_in(item_of([shown_box("link", ".link")])), undefined);
});

test("the reddit shape: the item is the summary of its details, and it is the fold control", () => {
  const item = item_of([], shown_box("comment summary", "details > summary"));
  assert.equal(name_of(fold_control_in(item)), "comment summary");
});

test("a target that matches nothing refuses and does not fold, while no target falls back to the fold control", () => {
  const item = item_of([shown_box("summary", "details > summary")]);
  assert.equal(toggle_control_in(item, ".missing"), undefined);
  assert.equal(name_of(toggle_control_in(item)), "summary");
  assert.equal(name_of(toggle_control_in(item_of([shown_box("native", 'type="checkbox"'), shown_box("summary", "details > summary")]))), "native");
});

test("the fold fallback leaves out a pressed toggle button", () => {
  // The fake applies the `:not([aria-pressed])` part of the selector to a flag, as the browser does to the attribute.
  const control = (name: string, pressed: boolean) => ({ name, matches: (selector: string) => !(selector.includes("[aria-pressed]") && pressed), checkVisibility: () => true, getClientRects: () => [{}] });
  const controls = [control("like", true), control("fold", false)];
  const item = { matches: () => false, querySelectorAll: (selector: string) => (selector.startsWith("[aria-expanded]") ? controls : []) } as unknown as Element;
  assert.equal(name_of(fold_control_in(item)), "fold");
});

test("the aria-expanded fallback skips menu buttons and text fields", () => {
  // A skipped control fails the selector's `:not(...)` part, which the fake reads off the selector text.
  const control = (name: string, skipped: boolean) => ({ name, matches: (selector: string) => !(skipped && selector.includes(":not(")), checkVisibility: () => true, getClientRects: () => [{}] });
  const item_with = (...controls: ReturnType<typeof control>[]) => ({ matches: () => false, querySelectorAll: (selector: string) => (selector.startsWith("[aria-expanded]") ? controls : []) }) as unknown as Element;
  assert.equal(name_of(fold_control_in(item_with(control("menu", true), control("combo", true), control("fold", false)))), "fold");
  assert.equal(fold_control_in(item_with(control("menu", true))), undefined);
});

test("the item_act bundle registers page.item_action and page.item_focus, and registers once", async () => {
  const registered: string[] = [];
  (globalThis as Record<string, unknown>).window = { addEventListener() {}, desertfox_host: { register_handler_: (id: string) => void registered.push(id) } };
  const bundle_url = new URL("../src/content/item_act/main.ts", import.meta.url).href;
  await import(`${bundle_url}?first`);
  await import(`${bundle_url}?second`);
  assert.deepEqual(registered, ["page.item_action", "page.item_focus"]);
});

test("target goes with toggle only, and the action is required", async () => {
  await import("../src/background/command_modules.ts");
  const { registry } = await import("../src/shared/registry/builtin.ts");
  const { check_args } = await import("../src/shared/registry/index.ts");
  const command = registry.get("page.item_action")!;
  assert.equal(check_args(command, { action: "toggle", target: ".star" }).ok, true);
  assert.equal(check_args(command, { action: "open", target: ".star" }).ok, false);
  assert.equal(check_args(command, { action: "open" }).ok, true);
  assert.equal(check_args(command, {}).ok, false);
});

test("an item that is itself a checkbox is the checkbox", () => {
  const item = item_of([], shown_box("self", 'role="checkbox"'));
  assert.equal(name_of(checkbox_in(item)), "self");
});

// Focus ring. An element is a fake with a `tabIndex`, a `disabled` flag and a `shown` flag, and the item holds its children.
import { next_focus } from "../src/content/item_act/focus.ts";
type Ring = { name: string; tabIndex: number; disabled: boolean; shown: boolean };
const ring_el = (name: string, over: Partial<Ring> = {}) => ({ name, tabIndex: 0, disabled: false, shown: true, ...over }) as Ring;
type Fake_el = Element & Ring;
const as_el = (fake: Ring) => Object.assign(fake, { matches: (selector: string) => (selector === ":disabled" ? fake.disabled : true), checkVisibility: () => fake.shown, getClientRects: () => (fake.shown ? [{}] : []) }) as unknown as Fake_el;
const ring_item = (children: Ring[], own_focusable = false) => {
  const els = children.map(as_el);
  return { els, item: { matches: () => own_focusable, querySelectorAll: () => els, contains: (other: unknown) => els.includes(other as never) } as unknown as Element };
};
const is_field = (element: Element) => (element as Fake_el).name.startsWith("field");
const step = (item: Element, active: Element | null, direction: "next" | "prev", page: Element[] = []) => (next_focus(item, active, direction, () => page, is_field) as Fake_el | undefined)?.name;

test("Tab steps through the children of the item in order and wraps", () => {
  const { els, item } = ring_item([ring_el("link"), ring_el("button"), ring_el("input")]);
  assert.equal(step(item, els[0]!, "next"), "button");
  assert.equal(step(item, els[1]!, "next"), "input");
  assert.equal(step(item, els[2]!, "next"), "link");
});

test("Shift-Tab steps back and wraps from the first to the last", () => {
  const { els, item } = ring_item([ring_el("link"), ring_el("button"), ring_el("input")]);
  assert.equal(step(item, els[2]!, "prev"), "button");
  assert.equal(step(item, els[0]!, "prev"), "input");
});

test("focus outside the ring starts at the first on Tab and at the last on Shift-Tab", () => {
  const { item } = ring_item([ring_el("a"), ring_el("b")]);
  assert.equal(step(item, null, "next"), "a");
  assert.equal(step(item, null, "prev"), "b");
});

test("disabled, tabindex -1 and hidden elements are skipped", () => {
  const { els, item } = ring_item([ring_el("link"), ring_el("off", { disabled: true }), ring_el("skip", { tabIndex: -1 }), ring_el("gone", { shown: false }), ring_el("button")]);
  assert.equal(step(item, els[0]!, "next"), "button");
  assert.equal(step(item, els[4]!, "prev"), "link");
});

test("a text field is skipped, so the ring wraps past it", () => {
  const { els, item } = ring_item([ring_el("link"), ring_el("field q"), ring_el("button")]);
  assert.equal(step(item, els[0]!, "next"), "button");
  assert.equal(step(item, els[2]!, "next"), "link");
  assert.equal(step(item, els[0]!, "prev"), "button");
  assert.equal(step(ring_item([ring_el("field only")]).item, null, "next"), undefined);
});

test("an item with no focusable child refuses", () => {
  const { item } = ring_item([ring_el("off", { disabled: true })]);
  assert.equal(step(item, null, "next"), undefined);
});

test("an item with only its link steps on through the page's focusables", () => {
  const { els, item } = ring_item([ring_el("link")]);
  const page = [as_el(ring_el("previous result")), els[0]!, as_el(ring_el("next result"))];
  assert.equal(step(item, els[0]!, "next", page), "next result");
  assert.equal(step(item, els[0]!, "prev", page), "previous result");
});

test("a step from a page control after the item's link goes on from that control, not from the link again", () => {
  const { els, item } = ring_item([ring_el("link")]);
  const page = [els[0]!, as_el(ring_el("second")), as_el(ring_el("third"))];
  assert.equal(step(item, page[1]!, "next", page), "third");
  assert.equal(step(item, page[2]!, "prev", page), "second");
});

test("a focusable item root joins the ring", () => {
  const { els, item } = ring_item([ring_el("button")], true);
  assert.equal(next_focus(item, null, "next", () => [item, els[0]!], is_field), item, "an item whose root and one child are focusable has a ring of two, starting at the root");
});

// Enter clicks the element that Tab focused only while the current item holds it. On a list that does not move the focus (an ARIA list with an active descendant), the current item can differ from the one Tab left the focus in.
test("Enter clicks the Tab-focused child of the current item, and the link when the current item is another one", async () => {
  const clicked: string[] = [];
  const globals = globalThis as Record<string, unknown>;
  const control = (name: string) => ({ name, tabIndex: 0, matches: (selector: string) => selector !== ":disabled", checkVisibility: () => true, getClientRects: () => [{}], focus() { globals.document = { ...(globals.document as object), activeElement: this }; }, click: () => void clicked.push(name) });
  const link = control("link");
  const button = control("button");
  const other_link = control("other link");
  const item_of = (...own: object[]) => ({ matches: () => false, querySelectorAll: () => own, contains: (element: unknown) => own.includes(element as object) });
  let current: { item: unknown; link: unknown } = { item: item_of(link, button), link };
  globals.document = { activeElement: link, documentElement: { querySelectorAll: () => [] }, addEventListener() {}, removeEventListener() {} };
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<void>>();
  globals.window = {
    addEventListener() {},
    removeEventListener() {},
    desertfox_host: {
      register_handler_: (id: string, handler: never) => void handlers.set(id, handler),
      run_command_: async (_id: string, _bundle: string, args: { take: (item: unknown, link: unknown) => void }) => args.take(current.item, current.link),
      is_editable_: () => false,
      pressed_keys_: () => 1,
    },
  };
  await import(`${new URL("../src/content/item_act/main.ts", import.meta.url).href}?enter_rule`);
  await handlers.get("page.item_focus")!({ direction: "next" });
  await handlers.get("page.item_action")!({ action: "open" });
  assert.deepEqual(clicked, ["button"], "Enter clicks the control Tab focused");
  // A move that does not focus makes another item current while the focus stays on the button.
  current = { item: item_of(other_link), link: other_link };
  await handlers.get("page.item_action")!({ action: "open" });
  assert.deepEqual(clicked, ["button", "other link"], "Enter opens the link of the current item");
});

// Drives the real handler with a fake host. A row is a fake item. The host answers each row's link by the row's own rule (`addresses`), as the item bundle does, while the first a[href] of the row (`first_links`, a vote link) is a different address.
async function run_open(action: string, mode: "item" | "item_visual", range: { addresses: (string | undefined)[]; from: number; to: number; first_links?: string[] }, match_target_?: () => unknown, repeat = false) {
  const sent: { url: string; where: string }[] = [];
  const events: string[] = [];
  const row = (address: string | undefined, index: number) => ({ link: address === undefined ? undefined : { href: address, getAttribute: () => address, baseURI: "https://page/" }, matches: () => false, querySelector: () => ({ href: range.first_links?.[index] ?? "https://first-link/" }) });
  const rows = range.addresses.map(row);
  const link_of = (item: (typeof rows)[number]) => item.link;
  const handlers = new Map<string, (args: Record<string, unknown>, repeat?: boolean) => Promise<unknown>>();
  const presses = { count: 1 };
  const listeners: ((event: KeyboardEvent) => void)[] = [];
  const host = {
    register_handler_: (id: string, handler: (args: Record<string, unknown>, repeat?: boolean) => Promise<unknown>) => handlers.set(id, handler),
    run_command_: (id: string, _bundle: string, args: { take: (...taken: unknown[]) => void }) => {
      if (id === "item.range" && mode === "item_visual") args.take(rows, rows.map((_, index) => `i${index}`), range.from, range.to, range.from, link_of);
      if (id === "item.current") args.take(rows[range.from], rows[range.from] && link_of(rows[range.from]!));
      return Promise.resolve({ ok: true });
    },
    set_mode_: (next: string) => events.push(`mode ${next}`),
    show_toast_: () => {},
    match_target_,
    pressed_keys_: () => presses.count,
  };
  const globals = globalThis as Record<string, unknown>;
  globals.window = { desertfox_host: host, addEventListener: (_type: string, listener: (event: KeyboardEvent) => void) => listeners.push(listener) };
  globals.browser = {
    runtime: {
      sendMessage: (message: { invocations: { args: { url: string; where: string } }[] }) => {
        sent.push(message.invocations[0]!.args);
        events.push(`open ${message.invocations[0]!.args.url}`);
        return Promise.resolve({ ok: true });
      },
    },
  };
  await import(`${new URL("../src/content/item_act/main.ts", import.meta.url).href}?open_${Math.random()}`);
  const outcome = await handlers.get("page.item_action")!({ action }, repeat).then(() => "ok", (error: Error) => error.message);
  // A keydown that content.js passed on. Answers whether the page and Firefox still get it.
  const passes_on = (key: string, repeat_of_held: boolean, isTrusted = true): boolean => {
    let kept = true;
    for (const listener of listeners) listener({ key, repeat: repeat_of_held, isTrusted, preventDefault: () => (kept = false), stopImmediatePropagation: () => {} } as unknown as KeyboardEvent);
    return kept;
  };
  return { sent, events, outcome, presses, passes_on };
}

const ONE_LINK = { addresses: ["https://a/"], from: 0, to: 0 };

test("the repeats of the key that acted are swallowed once content.js passes them on, until the next press", async () => {
  const { presses, passes_on } = await run_open("open_background", "item", ONE_LINK);
  assert.deepEqual([passes_on("Enter", true), passes_on(" ", true)], [false, false]);
  // content.js took the next press, so only its count tells.
  presses.count++;
  assert.equal(passes_on("Enter", true), true);
});

test("a press that content.js neither counts nor takes, as in an IME, ends the swallowing too", async () => {
  const { passes_on } = await run_open("open_background", "item", ONE_LINK);
  assert.equal(passes_on("Process", false), true);
  assert.equal(passes_on("Enter", true), true);
});

test("a keydown the page sends itself neither ends the swallowing nor is swallowed", async () => {
  const { passes_on } = await run_open("open_background", "item", ONE_LINK);
  assert.equal(passes_on("Enter", false, false), true);
  assert.equal(passes_on("Enter", true, false), true);
  assert.equal(passes_on("Enter", true), false);
});

test("the swallowing leaves presses, the repeats of other keys and a page with no action alone", async () => {
  const { passes_on } = await run_open("open_background", "item", ONE_LINK);
  for (const key of ["j", "ArrowDown", "Backspace"]) assert.equal(passes_on(key, true), true, key);
  assert.equal(passes_on("Enter", false), true);
  const refused_repeat = await run_open("open", "item", ONE_LINK, undefined, true);
  assert.equal(refused_repeat.passes_on("Enter", true), true);
});

test("no action runs on a held key's repeat, and each refuses with no message so the rest of its binding stops too", async () => {
  for (const [action, mode] of [["open", "item"], ["open_background", "item"], ["toggle", "item"], ["open_range", "item_visual"], ["open_background", "item_visual"], ["toggle_range", "item_visual"]] as const) {
    let asked = 0;
    const { sent, events, outcome } = await run_open(action, mode, { addresses: ["https://a/", "https://b/"], from: 0, to: 1 }, () => void asked++, true);
    assert.deepEqual({ sent, events, outcome, asked }, { sent: [], events: [], outcome: "", asked: 0 }, `${action} in ${mode}`);
  }
});

test("open_range opens the first item here, the rest in background tabs in order, then ends the selection", async () => {
  const { sent, events } = await run_open("open_range", "item_visual", { addresses: ["https://a/", "https://b/", "https://c/", "https://d/"], from: 0, to: 2 });
  assert.deepEqual(sent.map((one) => one.url).sort(), ["https://a/", "https://b/", "https://c/"]);
  assert.deepEqual(sent.filter((one) => one.where === "here").map((one) => one.url), ["https://a/"]);
  assert.deepEqual(events, ["open https://b/", "open https://c/", "open https://a/", "mode item"]);
});

test("open_range skips an item with no link and takes the first link as the one opened here", async () => {
  const { sent } = await run_open("open_range", "item_visual", { addresses: [undefined, "https://b/", "https://c/"], from: 0, to: 2 });
  assert.deepEqual(sent, [{ url: "https://c/", where: "background" }, { url: "https://b/", where: "here" }]);
});

test("open_background opens every selected item in background tabs and ends the selection", async () => {
  const { sent, events } = await run_open("open_background", "item_visual", { addresses: ["https://a/", "https://b/"], from: 0, to: 1 });
  assert.deepEqual(sent, [{ url: "https://b/", where: "background" }, { url: "https://a/", where: "background" }]);
  assert.equal(events.at(-1), "mode item");
});

test("open_background in item mode opens the current item in a background tab and leaves the mode", async () => {
  const { sent, events } = await run_open("open_background", "item", { addresses: ["https://a/", "https://b/"], from: 1, to: 1 });
  assert.deepEqual(sent, [{ url: "https://b/", where: "background" }]);
  assert.deepEqual(events, ["open https://b/"]);
});

test("a range with no link refuses and keeps the selection", async () => {
  const { sent, events, outcome } = await run_open("open_range", "item_visual", { addresses: [undefined], from: 0, to: 0 });
  assert.equal(outcome, "No link to open");
  assert.deepEqual([sent, events], [[], []]);
});

test("the link of each item is the row's link, not the first a[href] of the item", async () => {
  const { sent } = await run_open("open_range", "item_visual", { addresses: ["https://story-a/", "https://story-b/"], first_links: ["https://vote-a/", "https://vote-b/"], from: 0, to: 1 });
  assert.deepEqual(sent, [{ url: "https://story-b/", where: "background" }, { url: "https://story-a/", where: "here" }]);
  const single = await run_open("open_background", "item", { addresses: ["https://story-a/"], first_links: ["https://vote-a/"], from: 0, to: 0 });
  assert.deepEqual(single.sent, [{ url: "https://story-a/", where: "background" }]);
});

test("an item whose row link finds nothing refuses, though it holds other links", async () => {
  const visual = await run_open("open_range", "item_visual", { addresses: [undefined, undefined], first_links: ["https://vote-a/", "https://vote-b/"], from: 0, to: 1 });
  assert.equal(visual.outcome, "No link to open");
  assert.deepEqual(visual.sent, []);
  const single = await run_open("open_background", "item", { addresses: [undefined], first_links: ["https://vote-a/"], from: 0, to: 0 });
  assert.equal(single.outcome, "No link to open");
  assert.deepEqual(single.sent, []);
});

test("a row link with no href (a role=button element) counts as no link", async () => {
  const buttons = await run_open("open_range", "item_visual", { addresses: ["", ""], from: 0, to: 1 });
  assert.equal(buttons.outcome, "No link to open");
  assert.deepEqual(buttons.sent, []);
  const mixed = await run_open("open_background", "item_visual", { addresses: ["", "https://b/"], from: 0, to: 1 });
  assert.deepEqual(mixed.sent, [{ url: "https://b/", where: "background" }]);
});

test("a hidden native checkbox with a shown label is taken last, and Space clicks the label", () => {
  const hidden = { name: "switch", kind: 'type="checkbox"', shown: false, label: true };
  assert.equal(name_of(checkbox_in(item_of([hidden]))), "switch");
  assert.equal(name_of(toggle_control_in(item_of([hidden]))), "switch label");
  assert.equal(name_of(checkbox_in(item_of([hidden, shown_box("aria", 'role="switch"')]))), "aria");
});

test("a hidden native checkbox with no shown label is not clicked", () => {
  assert.equal(checkbox_in(item_of([{ name: "bare", kind: 'type="checkbox"', shown: false }])), undefined);
  assert.equal(toggle_control_in(item_of([{ name: "dim", kind: 'type="checkbox"', shown: false, label: false }])), undefined);
});

test("a site target replaces the hidden-label search", () => {
  const hidden = { name: "switch", kind: 'type="checkbox"', shown: false, label: true };
  assert.equal(checkbox_in(item_of([hidden]), ".missing"), undefined);
  assert.equal(name_of(checkbox_in(item_of([hidden, shown_box("star", ".star")]), ".star")), "star");
  assert.equal(toggle_control_in(item_of([hidden]), ".star"), undefined);
});

test("a hidden checkbox with a shown label comes before a fold control", () => {
  const hidden = { name: "switch", kind: 'type="checkbox"', shown: false, label: true };
  assert.equal(name_of(toggle_control_in(item_of([hidden, shown_box("summary", "details > summary")]))), "switch label");
});

test("a hidden checkbox with a shown label comes before the media step", () => {
  const hidden = { name: "switch", kind: 'type="checkbox"', shown: false, label: true };
  assert.equal(name_of(toggle_control_in(item_of([hidden, shown_box("video", "video")]))), "switch label");
});

// A fake media element. `play_result` is what play() returns, so a test can make it reject.
const media_item = (players: { name: string; shown: boolean; paused?: boolean; ended?: boolean; play_result?: Promise<void>; shadow?: unknown[] }[], log: string[]) =>
  ({
    querySelectorAll: () =>
      players.map((player) => ({
        localName: "video",
        openOrClosedShadowRoot: null,
        checkVisibility: () => player.shown,
        getClientRects: () => (player.shown ? [{}] : []),
        paused: player.paused ?? true,
        ended: player.ended ?? false,
        play: () => (log.push(`play ${player.name}`), player.play_result ?? Promise.resolve()),
        pause: () => void log.push(`pause ${player.name}`),
      })),
  }) as unknown as Element;

test("Space on an item with media and nothing to click plays a paused video and pauses a playing one", () => {
  const log: string[] = [];
  assert.equal(toggle_media_in(media_item([{ name: "a", shown: true }], log)), true);
  assert.equal(toggle_media_in(media_item([{ name: "b", shown: true, paused: false }], log)), true);
  assert.equal(toggle_media_in(media_item([{ name: "c", shown: true, ended: true, paused: false }], log)), true);
  assert.deepEqual(log, ["play a", "pause b", "play c"]);
});

test("the media step is last: a checkbox or a fold control comes first, and the toggle control leaves media alone", () => {
  const item = item_of([shown_box("native", 'type="checkbox"'), shown_box("summary", "details > summary")]);
  assert.equal(name_of(toggle_control_in(item)), "native");
  assert.equal(toggle_control_in(item_of([shown_box("video", "video")])), undefined);
});

test("with several players the first shown one is taken, and an item with none shown has no media step", () => {
  const log: string[] = [];
  assert.equal(toggle_media_in(media_item([{ name: "hidden", shown: false }, { name: "first", shown: true }, { name: "second", shown: true }], log)), true);
  assert.deepEqual(log, ["play first"]);
  assert.equal(toggle_media_in(media_item([{ name: "hidden", shown: false }], log)), false);
  assert.equal(toggle_media_in(media_item([], log)), false);
});

test("a play() the browser refuses is dropped and raises nothing", async () => {
  const log: string[] = [];
  const rejected = Promise.reject(new Error("NotAllowedError"));
  assert.equal(toggle_media_in(media_item([{ name: "a", shown: true, play_result: rejected }], log)), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(log, ["play a"]);
});

test("a video inside a closed shadow root is found", () => {
  const log: string[] = [];
  const inner = { localName: "video", checkVisibility: () => true, getClientRects: () => [{}], paused: true, ended: false, play: () => (log.push("play inner"), Promise.resolve()), pause: () => {}, openOrClosedShadowRoot: null };
  const host = { localName: "x-player", openOrClosedShadowRoot: { querySelectorAll: () => [inner] }, shadowRoot: null };
  assert.equal(toggle_media_in({ querySelectorAll: () => [host] } as unknown as Element), true);
  assert.deepEqual(log, ["play inner"]);
});

test("with several players, a playing one is paused even when a paused one comes first", () => {
  const log: string[] = [];
  assert.equal(toggle_media_in(media_item([{ name: "first", shown: true }, { name: "second", shown: true, paused: false }, { name: "third", shown: true, paused: false }], log)), true);
  assert.deepEqual(log, ["pause second"]);
});

test("a row with a target skips the media step", () => {
  const log: string[] = [];
  assert.equal(toggle_media_in(media_item([{ name: "a", shown: true }], log), ".star"), false);
  assert.deepEqual(log, []);
});

test("an item that is itself a custom-player host finds the video in its own shadow root", () => {
  const log: string[] = [];
  const inner = { localName: "video", checkVisibility: () => true, getClientRects: () => [{}], paused: true, ended: false, play: () => (log.push("play inner"), Promise.resolve()), pause: () => {}, openOrClosedShadowRoot: null };
  const item = { querySelectorAll: () => [], openOrClosedShadowRoot: { querySelectorAll: () => [inner] }, shadowRoot: null };
  assert.equal(toggle_media_in(item as unknown as Element), true);
  assert.deepEqual(log, ["play inner"]);
});

test("what a page search found stands in for the item's link, and for the item outside every item, and a held Enter refuses with no message", async () => {
  // An SVG link: its `href` is an object, and only the attribute holds the address, here a relative one.
  const match = { href: { baseVal: "match" }, getAttribute: () => "match", baseURI: "https://page/" };
  const in_item = await run_open("open_background", "item", { addresses: ["https://a/"], from: 0, to: 0 }, () => match);
  assert.deepEqual(in_item.sent, [{ url: "https://page/match", where: "background" }]);
  const outside = await run_open("open_background", "item", { addresses: [], from: 0, to: 0 }, () => match);
  assert.deepEqual(outside.sent, [{ url: "https://page/match", where: "background" }]);
  const held = await run_open("open_background", "item", { addresses: ["https://a/"], from: 0, to: 0 }, () => {
    throw new Error("");
  });
  assert.deepEqual([held.sent, held.outcome], [[], ""]);
  const none = await run_open("open_background", "item", { addresses: ["https://a/"], from: 0, to: 0 }, () => undefined);
  assert.deepEqual(none.sent, [{ url: "https://a/", where: "background" }]);
});

// The real item actions and the real search target on one host: the key is pressed while the hints bundle still looks, and then something newer drops its answer.
async function press_then_drop(id: string, args: Record<string, unknown>, drop: "j" | "n" | "click") {
  const log: string[] = [];
  const own_document = { activeElement: null as unknown, documentElement: { querySelectorAll: () => [] }, addEventListener() {}, removeEventListener() {} };
  const control = (name: string, ...kinds: string[]) => ({ name, tabIndex: 0, labels: [], matches: (selector: string) => kinds.some((kind) => selector.includes(kind)), checkVisibility: () => true, getClientRects: () => [{}], focus: () => void log.push(`focus ${name}`), click: () => void log.push(`click ${name}`) });
  const box = control("box", 'input[type="checkbox"]', "input,");
  const link = control("link", "a[href]");
  const item = { matches: () => false, contains: () => false, querySelectorAll: (selector: string) => [box, link].filter((own) => own.matches(selector)) };
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<void>>();
  const answers: (() => void)[] = [];
  const facts = { focused: null as unknown, pressed: 0 };
  const host = {
    register_handler_: (command: string, handler: never) => void handlers.set(command, handler),
    run_command_: (command: string, _bundle: string, call: { take: (...taken: unknown[]) => void }) => {
      if (command === "item.current") return Promise.resolve(call.take(item, link));
      if (command !== "hint.target") return Promise.resolve();
      return new Promise((resolve) => answers.push(() => (call.take(control("target", "button"), () => void log.push("focus target")), resolve({ ok: true }))));
    },
    get_mode: () => "item",
    focused_: () => facts.focused,
    is_editable_: () => false,
    pressed_keys_: () => facts.pressed,
    match_target_: undefined as unknown,
  };
  Object.assign(globalThis, { document: own_document, window: { desertfox_host: host, addEventListener() {} } });
  await import(`${new URL("../src/content/item_act/main.ts", import.meta.url).href}?drop_${Math.random()}`);
  const follow = create_match_target(host as never, () => {});
  const land = () => follow({ ownerDocument: own_document } as never, () => true);
  land();
  facts.pressed++;
  const outcome = handlers.get(id)!(args).then(() => "ok", (error: Error) => error.message);
  await new Promise((resolve) => setImmediate(resolve));
  if (drop === "j") host.match_target_ = undefined;
  else if (drop === "n") land();
  else facts.focused = control("other", "button");
  answers[0]!();
  return { log, outcome: await outcome };
}

test("Space and Tab still act on their item when j, n or a click drops the search's answer, and only Enter and Ctrl+Enter do nothing", async () => {
  for (const drop of ["j", "n", "click"] as const) {
    assert.deepEqual(await press_then_drop("page.item_action", { action: "toggle" }, drop), { log: ["focus box", "click box"], outcome: "ok" }, `Space, ${drop}`);
    assert.deepEqual(await press_then_drop("page.item_focus", { direction: "next" }, drop), { log: ["focus box"], outcome: "ok" }, `Tab, ${drop}`);
    for (const action of ["open", "open_background"]) assert.deepEqual(await press_then_drop("page.item_action", { action }, drop), { log: [], outcome: "" }, `${action}, ${drop}`);
  }
});
