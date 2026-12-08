import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { player_box } from "../../src/content/player_box.ts";
import { word_range_at, element_address, has_usable_address, is_inside_link, is_media, perform, takes_typing } from "../../src/content/lib/actions.ts";
import type { HintAction } from "../../src/content/lib/actions.ts";

// Node has no DOM events. The fakes only need the type and the position.
class FakeMouseEvent {
  type: string;
  constructor(type: string, init: { clientX?: number; clientY?: number; button?: number } = {}) {
    this.type = type;
    Object.assign(this, init);
  }
}
class FakePointerEvent extends FakeMouseEvent {
  kind = "pointer";
}
Object.assign(globalThis, { MouseEvent: FakeMouseEvent, PointerEvent: FakePointerEvent });

function fixture(local: string, extra: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const element = { localName: local, click: () => calls.push("click"), focus: () => calls.push("focus"), remove: () => calls.push("remove"), dispatchEvent: (event: { type: string }) => { calls.push(event.type); return !(extra.cancel as string[] | undefined)?.includes(event.type); }, getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 40 }), ...extra };
  const opened: [string, string][] = [];
  const copied: string[] = [];
  const started: string[] = [];
  const images: unknown[] = [];
  const deps = { open_link_: (url: string, place: string) => opened.push([url, place]), copy: (text: string) => copied.push(text), strip_: (address: string) => address, image_action: (request: unknown) => images.push(request), start_mode_: (_target: unknown, mode: string) => started.push(mode) };
  const run = (action: HintAction) => perform(action, element as never, deps as never);
  return { calls, opened, copied, started, images, run, element };
}

const MOUSE_SEQUENCE = ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointerdown", "mousedown", "focus", "pointerup", "mouseup", "click"];

test("here sends the mouse events a real click sends, with click last", () => {
  const page = fixture("a", { href: "https://example.com/" });
  page.run("here");
  assert.deepEqual(page.calls, MOUSE_SEQUENCE);
  assert.deepEqual(page.opened, []);
});

test("here clicks an SVG element, which has no click(), with a click event", () => {
  const sent: unknown[] = [];
  const page = fixture("circle", { click: undefined });
  const dispatch = page.element.dispatchEvent;
  page.element.dispatchEvent = (event: { type: string }) => (event.type === "click" && sent.push(event), dispatch(event));
  page.run("here");
  assert.deepEqual(page.calls, MOUSE_SEQUENCE);
  assert.equal(sent.length, 1);
  assert.equal((sent[0] as FakePointerEvent).kind, "pointer");
  assert.equal((sent[0] as { pointerType?: string }).pointerType, "mouse");
  assert.equal((sent[0] as { detail?: number }).detail, 1);
});

test("a cancelled mousedown keeps the focus where the page put it", () => {
  const page = fixture("a", { href: "https://example.com/", cancel: ["mousedown"] });
  page.run("here");
  assert.deepEqual(page.calls, MOUSE_SEQUENCE.filter((type) => type !== "focus"));
});

test("a cancelled pointerdown skips mousedown, mouseup and focus and still clicks", () => {
  const page = fixture("a", { href: "https://example.com/", cancel: ["pointerdown"] });
  page.run("here");
  assert.deepEqual(page.calls, ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointerdown", "pointerup", "click"]);
});

test("here sends the mouse events from the middle of the element", () => {
  const sent: { type: string; clientX?: number; clientY?: number; button?: number }[] = [];
  const element = { localName: "div", click: () => {}, focus: () => {}, remove: () => {}, dispatchEvent: (event: never) => sent.push(event), getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 40 }) };
  perform("here", element as never, { open_link_: () => {}, copy: () => {}, strip_: (address: string) => address, image_action: () => Promise.resolve(), start_mode_: () => {}, inspect_: () => Promise.resolve() });
  const down = sent.find((event) => event.type === "mousedown");
  assert.deepEqual([down?.clientX, down?.clientY, down?.button], [60, 40, 0]);
});

test("here clicks a link", () => {
  const page = fixture("a", { href: "https://example.com/" });
  page.run("here");
  assert.equal(page.calls.at(-1), "click");
  assert.deepEqual(page.opened, []);
});

test("tab, background and window open the address in that place", () => {
  for (const place of ["tab", "background", "window"] as const) {
    const page = fixture("a", { href: "https://example.com/x" });
    page.run(place);
    assert.deepEqual(page.opened, [["https://example.com/x", place]]);
    assert.deepEqual(page.calls, []);
  }
});

test("an element with no usable address is clicked instead of opened", () => {
  const page = fixture("button");
  page.run("tab");
  assert.deepEqual(page.calls, MOUSE_SEQUENCE);
  const script = fixture("a", { href: "javascript:void(0)" });
  script.run("background");
  assert.deepEqual(script.opened, []);
});

test("here focuses a text field and clicks a checkbox", () => {
  const text = fixture("input", { type: "text" });
  text.run("here");
  assert.deepEqual(text.calls, ["focus"]);
  const box = fixture("input", { type: "checkbox" });
  box.run("here");
  assert.deepEqual(box.calls, MOUSE_SEQUENCE);
});

test("focus focuses and delete removes", () => {
  const page = fixture("div");
  page.run("focus");
  page.run("delete");
  assert.deepEqual(page.calls, ["focus", "remove"]);
});

test("takes_typing knows fields from buttons", () => {
  assert.equal(takes_typing({ localName: "textarea" } as never), true);
  assert.equal(takes_typing({ localName: "select" } as never), true);
  assert.equal(takes_typing({ localName: "div", isContentEditable: true } as never), true);
  assert.equal(takes_typing({ localName: "input", type: "submit" } as never), false);
  assert.equal(takes_typing({ localName: "a" } as never), false);
});

test("element_address takes a link's href and refuses script addresses", () => {
  assert.equal(element_address({ localName: "a", href: "JavaScript:alert(1)" } as never), undefined);
  assert.equal(element_address({ localName: "a", href: "" } as never), undefined);
  assert.equal(element_address({ localName: "a", href: "https://a.test/" } as never), "https://a.test/");
});

const img = (extra: Record<string, unknown>) => ({ localName: "img", ...extra }) as never;

test("element_address of an image prefers what the browser loaded, then src, then a lazy attribute", () => {
  assert.equal(element_address(img({ currentSrc: "https://a.test/chosen.avif", src: "https://a.test/a.jpg" })), "https://a.test/chosen.avif");
  assert.equal(element_address(img({ currentSrc: "", src: "https://a.test/a.jpg" })), "https://a.test/a.jpg");
  const lazy = { currentSrc: "", src: "data:image/gif;base64,R0lG", getAttribute: (name: string) => (name === "data-src" ? "https://a.test/real.jpg" : null) };
  assert.equal(element_address(img(lazy)), "https://a.test/real.jpg");
  assert.equal(element_address(img({ currentSrc: "", src: "", getAttribute: () => null })), undefined);
});

test("element_address refuses blob addresses and long inline data, and keeps a short inline image", () => {
  assert.equal(element_address(img({ currentSrc: "blob:https://a.test/1" })), undefined);
  assert.equal(element_address(img({ currentSrc: `data:image/png;base64,${"A".repeat(9000)}` })), undefined);
  assert.equal(element_address(img({ currentSrc: "data:image/png;base64,AAAA" })), "data:image/png;base64,AAAA");
});

test("element_address reads an image button, a media source and, on request, a background", () => {
  assert.equal(element_address({ localName: "input", type: "image", src: "https://a.test/b.png" } as never), "https://a.test/b.png");
  assert.equal(element_address({ localName: "video", currentSrc: "https://a.test/v.mp4" } as never), "https://a.test/v.mp4");
  const box = { localName: "div", ownerDocument: { defaultView: { getComputedStyle: () => ({ backgroundImage: 'linear-gradient(red, blue), url("https://a.test/h.jpg")' }) } } } as never;
  assert.equal(element_address(box), undefined);
  assert.equal(element_address(box, true), "https://a.test/h.jpg");
});

test("a relative lazy attribute resolves against the base URL", () => {
  const lazy = { currentSrc: "", src: "", baseURI: "https://a.test/page/", getAttribute: () => "/img/real.jpg" };
  assert.equal(element_address(img(lazy)), "https://a.test/img/real.jpg");
});

test("a background url keeps a closing parenthesis inside its quotes", () => {
  const box = { localName: "div", ownerDocument: { defaultView: { getComputedStyle: () => ({ backgroundImage: 'url("https://a.test/a_(1).jpg")' }) } } } as never;
  assert.equal(element_address(box, true), "https://a.test/a_(1).jpg");
});

test("under the images filter a background image wins over the href of its link", () => {
  const link = { localName: "a", href: "https://a.test/post", ownerDocument: { defaultView: { getComputedStyle: () => ({ backgroundImage: 'url("https://a.test/h.jpg")' }) } } } as never;
  assert.equal(element_address(link, true), "https://a.test/h.jpg");
  assert.equal(element_address(link), "https://a.test/post");
});

test("a short data image can be copied but not opened", () => {
  const inline = img({ currentSrc: "data:image/png;base64,AAAA" });
  assert.equal(has_usable_address(inline, true, true), false);
  assert.equal(has_usable_address(inline, true, false), true);
});

test("an image inside a link gives its own address, never the link's", () => {
  assert.equal(element_address(img({ currentSrc: "https://a.test/thumb.jpg", parentElement: { href: "https://a.test/post" } })), "https://a.test/thumb.jpg");
});

test("copy and the open actions use the image address", () => {
  const page = fixture("img", { currentSrc: "https://a.test/a.jpg" });
  page.run("copy");
  page.run("tab");
  assert.deepEqual(page.copied, ["https://a.test/a.jpg"]);
  assert.deepEqual(page.opened, [["https://a.test/a.jpg", "tab"]]);
});

test("copy of an image with no web address refuses and copies nothing", () => {
  const page = fixture("img", { currentSrc: "blob:https://a.test/1", textContent: "" });
  assert.deepEqual(page.run("copy"), { ok: false, message: "This element has no web address" });
  assert.deepEqual(page.copied, []);
});

test("copy writes the link address and copy_text writes the text", () => {
  const link = fixture("a", { href: "https://a.test/x", textContent: "  A link " });
  link.run("copy");
  link.run("copy_text");
  assert.deepEqual(link.copied, ["https://a.test/x", "A link"]);
  assert.deepEqual(link.calls, []);
});

test("copy falls back to the text for an element with no address", () => {
  const heading = fixture("h1", { textContent: "Title" });
  heading.run("copy");
  assert.deepEqual(heading.copied, ["Title"]);
});

test("copy_html copies the whole outer HTML and names it in the toast", () => {
  const whats: (string | undefined)[] = [];
  const outer_html = "<div id=\"a\"><b>x</b></div>";
  const element = { localName: "div", outerHTML: outer_html };
  const copied: string[] = [];
  perform("copy_html", element as never, { copy: (text: string, what?: string) => void (copied.push(text), whats.push(what)) } as never);
  assert.deepEqual(copied, [outer_html]);
  assert.deepEqual(whats, ["HTML"]);
});

test("inspect hands the element to the inspect dependency and does nothing else to it", () => {
  const element = { localName: "div", click: () => assert.fail("click"), focus: () => assert.fail("focus") };
  const handed: unknown[] = [];
  const answer = Promise.resolve({ ok: false, message: "press F12" });
  const result = perform("inspect", element as never, { inspect_: (target: unknown) => (handed.push(target), answer) } as never);
  assert.deepEqual(handed, [element]);
  assert.equal(result, answer);
});

// Uniqueness itself is covered in selector_of.test.ts. This only checks that the action counts matches in the root of the element and copies the result.
test("copy_selector counts matches in the root of the element", () => {
  const root = { querySelectorAll: (selector: string) => ({ length: selector === "#main" ? 1 : 2 }) };
  const page = fixture("main", { id: "main", classList: [], parentElement: null, parentNode: null, getRootNode: () => root });
  page.run("copy_selector");
  assert.deepEqual(page.copied, ["#main"]);
});

test("caret and visual hand the element to the caret start and do nothing else", () => {
  for (const mode of ["caret", "visual"] as const) {
    const page = fixture("p");
    page.run(mode);
    assert.deepEqual(page.started, [mode]);
    assert.deepEqual(page.calls, []);
  }
  for (const action of ["here", "tab", "copy", "copy_text", "delete", "focus"] as const) {
    const page = fixture("a", { href: "https://example.com/" });
    page.run(action);
    assert.deepEqual(page.started, []);
  }
});

function box_fixture(attributes: Record<string, string>) {
  const calls: string[] = [];
  const element = {
    localName: "div",
    click: () => {},
    remove: () => {},
    focus: () => calls.push("focus"),
    tabIndex: Number(attributes.tabindex ?? -1),
    setAttribute: (name: string, value: string) => { attributes[name] = value; calls.push(`set ${name}=${value}`); },
  };
  return { element, calls, attributes };
}

const NO_DEPS = { open_link_: () => {}, copy: () => {}, strip_: (address: string) => address, image_action: () => Promise.resolve(), start_mode_: () => {}, inspect_: () => Promise.resolve() };

test("focus gives a box without tabindex tabindex=-1 before it focuses and leaves the page's style alone", () => {
  const page = box_fixture({});
  perform("focus", page.element as never, NO_DEPS);
  assert.deepEqual(page.calls, ["set tabindex=-1", "focus"]);
});

test("focus keeps a tabindex the page set", () => {
  const page = box_fixture({ tabindex: "0" });
  perform("focus", page.element as never, NO_DEPS);
  assert.equal(page.attributes.tabindex, "0");
});

// The element reads a different computed look once focused when the page restyles `:focus`.
function marked_fixture(restyles_on_focus: boolean, context: TestContext) {
  const page = box_fixture({});
  let focused = false;
  const doc = { defaultView: { getComputedStyle: () => ({ getPropertyValue: () => (focused && restyles_on_focus ? "ring" : "none") }) } };
  const before = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).document = doc;
  context.after(() => ((globalThis as Record<string, unknown>).document = before));
  Object.assign(page.element, { ownerDocument: doc, focus: () => { focused = true; page.calls.push("focus"); } });
  return page;
}

test("focus draws the mark when the page style shows no focus", (context) => {
  const page = marked_fixture(false, context);
  const marked: unknown[] = [];
  perform("focus", page.element as never, { ...NO_DEPS, mark_: (target) => marked.push(target) });
  assert.deepEqual(marked, [page.element]);
});

test("focus draws no mark when the page style already shows the focus", (context) => {
  const page = marked_fixture(true, context);
  const marked: unknown[] = [];
  perform("focus", page.element as never, { ...NO_DEPS, mark_: (target) => marked.push(target) });
  assert.deepEqual(marked, []);
});

test("focus on a box that is focusable already leaves its tabindex alone", () => {
  const link = box_fixture({});
  Object.assign(link.element, { localName: "a", tabIndex: 0 });
  perform("focus", link.element as never, { open_link_: () => {}, copy: () => {}, strip_: (address: string) => address, image_action: () => Promise.resolve(), start_mode_: () => {}, inspect_: () => Promise.resolve() });
  assert.equal("tabindex" in link.attributes, false);
});


const ENTER = ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"];
const LEAVE = ["pointerout", "pointerleave", "mouseout", "mouseleave"];

test("hover sends the enter events in order, with no click and no focus", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const page = fixture("div");
  page.run("hover");
  assert.deepEqual(page.calls, ENTER);
  unhover();
});

test("hover events bubble except enter and leave, and come from the middle", async () => {
  const { hover, unhover } = await import("../../src/content/lib/hover.ts");
  const sent: { type: string; bubbles: boolean; clientX: number; clientY: number }[] = [];
  hover({ localName: "div", click: () => {}, focus: () => {}, remove: () => {}, dispatchEvent: (event: never) => sent.push(event), getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 40 }) } as never);
  unhover();
  for (const event of sent) assert.equal(event.bubbles, !/(enter|leave)$/.test(event.type), event.type);
  assert.deepEqual([sent[0]!.clientX, sent[0]!.clientY], [60, 40]);
});

test("a second hover clears the first exactly once, before its own enter events", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  const first = fixture("div");
  const second = fixture("div");
  first.run("hover");
  second.run("hover");
  assert.deepEqual(first.calls, [...ENTER, ...LEAVE]);
  assert.deepEqual(second.calls, ENTER);
  unhover();
  unhover();
  assert.deepEqual(second.calls, [...ENTER, ...LEAVE]);
});

test("unhover with nothing hovered sends nothing, and a removed element is dropped without events", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const page = fixture("div", { isConnected: true });
  const element = fixture("div", { isConnected: false });
  page.run("hover");
  element.run("hover");
  assert.deepEqual(page.calls, [...ENTER, ...LEAVE]);
  unhover();
  assert.deepEqual(element.calls, ENTER);
});

// Nested fakes: a menu holds an item, and contains() answers for the tree.
function tree() {
  const menu = fixture("div");
  const item = fixture("a", { href: "https://example.com/" });
  const outside = fixture("div");
  Object.assign(menu.element, { parentElement: null });
  Object.assign(item.element, { parentElement: menu.element });
  return { menu, item, outside };
}

const OUT_ONLY = ["pointerout", "mouseout"];

test("hovering an item inside the hovered menu leaves the menu entered", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const { menu, item } = tree();
  menu.run("hover");
  const before = menu.calls.length;
  item.run("hover");
  assert.deepEqual(menu.calls.slice(before), OUT_ONLY);
  assert.deepEqual(item.calls.filter((type) => type === "mouseenter" || type === "pointerenter"), ["pointerenter", "mouseenter"]);
  unhover();
  assert.deepEqual(item.calls.slice(-4), LEAVE);
});

test("hovering an item inside the menu enters the item and not the menu again", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const { menu, item } = tree();
  menu.run("hover");
  item.run("hover");
  assert.equal(menu.calls.filter((type) => type === "mouseenter").length, 1);
  unhover();
});

test("a click pick inside the hovered menu leaves the menu entered, then clicks", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const { menu, item } = tree();
  menu.run("hover");
  const before = menu.calls.length;
  item.run("here");
  assert.deepEqual(menu.calls.slice(before), OUT_ONLY);
  assert.equal(item.calls.at(-1), "click");
});

test("after a pick inside the hovered menu, Escape still closes the menu", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const { menu, item } = tree();
  menu.run("hover");
  item.run("here");
  const before = menu.calls.length;
  unhover();
  assert.deepEqual(menu.calls.slice(before), ["pointerleave", "mouseleave"]);
});

test("a click pick outside the hovered element leaves it fully, before the click", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const { menu, outside } = tree();
  menu.run("hover");
  outside.run("here");
  assert.deepEqual(menu.calls, [...ENTER, ...LEAVE]);
  unhover();
  assert.deepEqual(menu.calls, [...ENTER, ...LEAVE]);
});

test("the leave events name the element the pointer goes to", async () => {
  const { hover, unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const sent: { type: string; relatedTarget: unknown }[] = [];
  const make = () => ({ localName: "div", click: () => {}, focus: () => {}, remove: () => {}, dispatchEvent: (event: never) => sent.push(event) });
  const one = make();
  const two = make();
  hover(one as never);
  hover(two as never);
  assert.equal(sent.find((event) => event.type === "mouseout")!.relatedTarget, two);
  assert.equal(sent.filter((event) => event.type === "mouseover").at(-1)!.relatedTarget, one);
  unhover();
});

test("the tab listener goes on once and a hidden tab clears the hover", async () => {
  const { hover, unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const listeners: (() => void)[] = [];
  const fake_document = { hidden: false, addEventListener: (_type: string, listener: () => void) => void listeners.push(listener) };
  Object.assign(globalThis, { document: fake_document });
  const page = fixture("div");
  try {
    hover(page.element as never);
    hover(page.element as never);
    assert.equal(listeners.length, 1);
    fake_document.hidden = true;
    const before = page.calls.length;
    listeners[0]!();
    assert.deepEqual(page.calls.slice(before), LEAVE);
  } finally {
    delete (globalThis as Record<string, unknown>).document;
    unhover();
  }
});

test("a move from a shadow host to an item inside its shadow root keeps the host entered", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const host = fixture("div");
  const inner = fixture("div");
  Object.assign(inner.element, { parentElement: null, getRootNode: () => ({ host: host.element }) });
  host.run("hover");
  const before = host.calls.length;
  inner.run("hover");
  assert.deepEqual(host.calls.slice(before), OUT_ONLY);
  unhover();
  assert.deepEqual(host.calls.slice(before + 2), ["pointerleave", "mouseleave"]);
});

test("every enter and leave event of one move shares the point, whatever box its element has", async () => {
  const { hover, unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const sent: { type: string; clientX: number; clientY: number }[] = [];
  const make = (box: { left: number; top: number; width: number; height: number }, parent?: unknown) => ({ localName: "div", click: () => {}, focus: () => {}, remove: () => {}, parentElement: parent ?? null, dispatchEvent: (event: never) => sent.push(event), getBoundingClientRect: () => box });
  const wide = make({ left: 0, top: 0, width: 1000, height: 1000 });
  const small = make({ left: 10, top: 10, width: 20, height: 20 }, wide);
  const other = make({ left: 500, top: 500, width: 10, height: 10 });
  hover(small as never);
  const entered = sent.splice(0).filter((event) => !event.type.endsWith("move"));
  assert.deepEqual(new Set(entered.map((event) => `${event.clientX},${event.clientY}`)), new Set(["20,20"]));
  hover(other as never);
  const left = sent.filter((event) => event.type.endsWith("out") || event.type.endsWith("leave"));
  const entered_other = sent.filter((event) => !left.includes(event) && !event.type.endsWith("move"));
  assert.deepEqual(new Set(left.map((event) => `${event.clientX},${event.clientY}`)), new Set(["20,20"]));
  assert.deepEqual(new Set(entered_other.map((event) => `${event.clientX},${event.clientY}`)), new Set(["505,505"]));
  unhover();
});

test("the two move events of an entry sit 1 px off the enter point, inside the element", async () => {
  const { hover, unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const sent: { type: string; clientX: number; clientY: number }[] = [];
  const box = { left: 10, top: 10, width: 20, height: 20 };
  hover({ dispatchEvent: (event: never) => sent.push(event), getBoundingClientRect: () => box } as never);
  const points = (type: string) => sent.filter((event) => event.type === type).map((event) => `${event.clientX},${event.clientY}`);
  assert.deepEqual(points("pointerover"), ["20,20"]);
  assert.deepEqual(points("pointermove"), ["21,20"]);
  assert.deepEqual(points("mousemove"), ["21,20"]);
  assert.ok(sent.filter((event) => event.type.endsWith("move")).every((event) => event.clientX > box.left && event.clientX < box.left + box.width), "a move left the box");
  unhover();
});

test("hovering the element that is already hovered sends nothing", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const page = fixture("div");
  page.run("hover");
  page.run("hover");
  assert.deepEqual(page.calls, ENTER);
  unhover();
  assert.deepEqual(page.calls, [...ENTER, ...LEAVE]);
});

test("enter and leave events stay inside their shadow tree, the others cross it", async () => {
  const { hover, unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const sent: { type: string; composed: boolean }[] = [];
  hover({ localName: "div", click: () => {}, focus: () => {}, remove: () => {}, dispatchEvent: (event: never) => sent.push(event) } as never);
  unhover();
  for (const event of sent) assert.equal(event.composed, !/(enter|leave)$/.test(event.type), event.type);
  assert.ok(sent.some((event) => event.type === "mouseover" && event.composed));
});

test("play_pause plays a paused media element and pauses a playing one", () => {
  const calls: string[] = [];
  const media = { paused: true, play: () => { calls.push("play"); f.element.paused = false; return Promise.resolve(); }, pause: () => { calls.push("pause"); f.element.paused = true; } };
  const f = fixture("video", media) as ReturnType<typeof fixture> & { element: { paused: boolean } };
  void f.run("play_pause");
  f.run("play_pause");
  assert.deepEqual(calls, ["play", "pause"]);
  assert.deepEqual(f.calls, []);
});

test("mute toggles muted and does not click", () => {
  const f = fixture("audio", { muted: false });
  f.run("mute");
  assert.equal((f.element as unknown as { muted: boolean }).muted, true);
  f.run("mute");
  assert.equal((f.element as unknown as { muted: boolean }).muted, false);
  assert.deepEqual(f.calls, []);
});

// A tree of fake elements for `;F`. A click on a control puts the top element of its tree in fullscreen, as a site's handler does.
type Node = { id: string; rect?: { width: number; height: number }; control?: boolean; children?: Node[] };

function fullscreen_tree(root: Node, denied_with?: string) {
  const requests: string[] = [];
  const clicks: string[] = [];
  const stack: unknown[] = [];
  const doc: Record<string, unknown> = { addEventListener: () => undefined, removeEventListener: () => undefined, documentElement: { id: "root" }, get fullscreenElement() { return stack.at(-1) ?? null; }, exitFullscreen: async () => void stack.pop() };
  const body: Record<string, unknown> = { id: "body", ownerDocument: doc, parentElement: null, parentNode: null, children: [] };
  doc.body = body;
  const nodes = new Map<string, Record<string, any>>();
  const below = (list: Record<string, any>[]): Record<string, any>[] => list.flatMap((child) => [child, ...below(child.children)]);
  const build = (spec: Node, parent: Record<string, unknown>): Record<string, any> => {
    const element: Record<string, any> = {
      id: spec.id,
      localName: spec.control ? "button" : spec.id === "video" ? "video" : "div",
      ownerDocument: doc,
      parentElement: parent,
      parentNode: parent,
      children: [],
      getRootNode: () => doc,
      getBoundingClientRect: () => ({ ...(spec.rect ?? { width: 100, height: 100 }), left: 0, top: 0, right: spec.rect?.width ?? 100, bottom: spec.rect?.height ?? 100 }),
      getAttribute: (name: string) => (name === "class" && spec.control ? "ytp-fullscreen-button" : null),
      closest(): unknown { return spec.control ? element : null; },
      contains(other: Record<string, any>) { for (let up: any = other; up; up = up.parentElement) if (up === element) return true; return false; },
      querySelectorAll: (selector: string) => (selector === "video" ? below(element.children).filter((item) => item.localName === "video") : below(element.children)),
      click() { clicks.push(spec.id); let top: any = element; while (top.parentElement !== body) top = top.parentElement; stack.push(top); },
      async requestFullscreen() { if (denied_with) throw new Error(denied_with); requests.push(spec.id); stack.push(element); },
    };
    nodes.set(spec.id, element);
    for (const child of spec.children ?? []) element.children.push(build(child, element));
    return element;
  };
  (body.children as unknown[]).push(build(root, body));
  Object.assign(globalThis, { document: doc });
  const run = (id: string) => perform("fullscreen", nodes.get(id) as never, {} as never);
  return { run, requests, clicks, stack };
}
const FULL_BUTTON: Node = { id: "full", control: true };
const WIDE = { width: 942, height: 530 };

test("fullscreen on a default YouTube player clicks the player's own button and requests nothing", async () => {
  const page = fullscreen_tree({ id: "player", rect: WIDE, children: [{ id: "container", rect: { width: 942, height: 0 }, children: [{ id: "video", rect: WIDE }] }, { id: "bar", rect: { width: 942, height: 40 }, children: [FULL_BUTTON] }] });
  assert.equal(await page.run("video"), undefined);
  assert.deepEqual([page.clicks, page.requests], [["full"], []]);
  assert.equal((page.stack.at(-1) as { id: string }).id, "player");
});

test("fullscreen on a theater mode YouTube player clicks the button although the video is narrower than the player", async () => {
  const page = fullscreen_tree({ id: "player", rect: { width: 1366, height: 600 }, children: [{ id: "container", rect: { width: 912, height: 513 }, children: [{ id: "video", rect: { width: 912, height: 513 } }] }, { id: "bar", rect: { width: 1366, height: 40 }, children: [FULL_BUTTON] }] });
  await page.run("video");
  assert.deepEqual([page.clicks, page.requests], [["full"], []]);
});

test("fullscreen on a bare video with no player and no button requests the video itself", async () => {
  const page = fullscreen_tree({ id: "video", rect: WIDE });
  await page.run("video");
  assert.deepEqual([page.clicks, page.requests], [[], ["video"]]);
});

test("fullscreen on a video with no site button requests the player box, not the page", async () => {
  const page = fullscreen_tree({ id: "page", rect: { width: 1366, height: 900 }, children: [{ id: "box", rect: WIDE, children: [{ id: "video", rect: WIDE }] }] });
  await page.run("video");
  assert.deepEqual([page.clicks, page.requests], [[], ["box"]]);
});

test("fullscreen leaves every level when the document is fullscreen already", async () => {
  const page = fullscreen_tree({ id: "player", rect: WIDE, children: [{ id: "video", rect: WIDE }] });
  await page.run("video");
  await page.run("video");
  assert.deepEqual([page.requests, page.stack], [["player"], []]);
});

test("player_box climbs to the outermost ancestor of the same size and stops at a bigger one", () => {
  const body = {};
  const doc = { body, documentElement: {} };
  const sized = (width: number, height: number, parentElement: unknown, parentNode: unknown = parentElement) => ({ getBoundingClientRect: () => ({ width, height }), parentElement, parentNode, ownerDocument: doc });
  const page = sized(900, 700, null);
  const outer = sized(320, 180, page);
  const inner = sized(320.5, 180, outer);
  const video = sized(320, 180, inner);
  assert.equal(player_box(video as never), outer);
  assert.equal(player_box(sized(320, 180, page) as never) !== page, true);
});

test("player_box never takes the body, even when it has the size of the video", () => {
  const body = {};
  const doc = { body, documentElement: {} };
  const video = { getBoundingClientRect: () => ({ width: 320, height: 180 }), parentElement: body, parentNode: body, ownerDocument: doc };
  Object.assign(body, { getBoundingClientRect: () => ({ width: 320, height: 180 }), parentElement: null, parentNode: null, ownerDocument: doc });
  assert.equal(player_box(video as never), video);
});

test("player_box steps from a shadow root to its host and keeps checking the size", () => {
  const doc = { body: {}, documentElement: {} };
  const host = { getBoundingClientRect: () => ({ width: 320, height: 180 }), parentElement: null, parentNode: null, ownerDocument: doc };
  const root = { host, parentNode: null };
  const video = { getBoundingClientRect: () => ({ width: 320, height: 180 }), parentElement: null, parentNode: root, ownerDocument: doc };
  assert.equal(player_box(video as never), host);
  const big_host = { ...host, getBoundingClientRect: () => ({ width: 640, height: 360 }) };
  const in_big = { ...video, parentNode: { host: big_host, parentNode: null } };
  assert.equal(player_box(in_big as never), in_big);
});

test("a refused play() or requestFullscreen() comes back as a failed outcome with the browser's message", async () => {
  const refused = () => Promise.reject(new Error("The play method is not allowed"));
  const play = fixture("video", { paused: true, play: refused });
  assert.deepEqual(await play.run("play_pause"), { ok: false, message: "The play method is not allowed" });
  const page = fullscreen_tree({ id: "video", rect: WIDE }, "Fullscreen request denied");
  assert.deepEqual(await page.run("video"), { ok: false, message: "Fullscreen request denied" });
});

test("the media actions refuse an element that is not media and do nothing else", () => {
  for (const action of ["play_pause", "mute", "fullscreen"] as const) {
    const link = fixture("a", { href: "https://example.com/", paused: true, play: () => assert.fail("played a link") });
    assert.deepEqual(link.run(action), { ok: false, message: "Not a media element" });
    assert.deepEqual(link.calls, []);
    assert.equal((link.element as { muted?: boolean }).muted, undefined);
  }
});

test("is_media knows video and audio", () => {
  assert.equal(is_media({ localName: "video" }), true);
  assert.equal(is_media({ localName: "audio" }), true);
  assert.equal(is_media({ localName: "div" }), false);
});

const frame = (extra: Record<string, unknown> = {}) => fixture("iframe", { src: "https://embed.test/video", ...extra });
const NO_ADDRESS = { ok: false, message: "This element has no web address" };

test("the address of a same-site frame is the page it shows now", () => {
  const page = frame({ contentDocument: { URL: "https://embed.test/moved" } });
  assert.equal(element_address(page.element as never), "https://embed.test/moved");
});

test("the address of a frame from another site is its src, because reading the document throws", () => {
  const page = frame();
  Object.defineProperty(page.element, "contentDocument", { get: () => { throw new Error("cross origin"); } });
  assert.equal(element_address(page.element as never), "https://embed.test/video");
});

test("a srcdoc frame, an about:blank frame and a frame with no src have no address", () => {
  assert.equal(element_address(frame({ getAttribute: () => "<p>x</p>" }).element as never), undefined);
  assert.equal(element_address(frame({ src: "about:blank", contentDocument: { URL: "about:blank" } }).element as never), undefined);
  assert.equal(element_address(frame({ src: "" }).element as never), undefined);
});

test("a same-site frame that still loads shows about:blank, so its src stands in", () => {
  const page = frame({ contentDocument: { URL: "about:blank" } });
  assert.equal(element_address(page.element as never), "https://embed.test/video");
});

test("a frame opens and copies its address, and refuses when it has none", () => {
  const page = frame();
  page.run("tab");
  page.run("copy");
  assert.deepEqual(page.opened, [["https://embed.test/video", "tab"]]);
  assert.deepEqual(page.copied, ["https://embed.test/video"]);
  const blank = frame({ src: "" });
  assert.deepEqual(blank.run("window"), NO_ADDRESS);
  assert.deepEqual(blank.run("copy"), NO_ADDRESS);
  assert.deepEqual(blank.calls, []);
});

test("a frame has no text to copy", () => {
  const page = frame();
  assert.deepEqual(page.run("copy_text"), { ok: false, message: "A frame has no text" });
  assert.deepEqual(page.copied, []);
});

test("focus, hover and delete reach a frame, and here focuses it instead of clicking", () => {
  const page = frame({ tabIndex: 0 });
  with_sent_messages(() => page.run("focus"));
  with_sent_messages(() => page.run("here"));
  assert.deepEqual(page.calls, ["focus", "focus"]);
  page.run("delete");
  assert.equal(page.calls.at(-1), "remove");
});

// The cue toast of `;ff` goes through the background, which words it from the user's keymap.
function with_sent_messages(body: () => void): unknown[] {
  const sent: unknown[] = [];
  (globalThis as unknown as { browser?: unknown }).browser = { runtime: { sendMessage: (message: unknown) => (sent.push(message), Promise.resolve()) } };
  try {
    body();
  } finally {
    delete (globalThis as unknown as { browser?: unknown }).browser;
  }
  return sent;
}

test("focus on a frame also focuses the frame's window, the call that enters a frame of another site", () => {
  const window_focus_calls: string[] = [];
  const page = frame({ tabIndex: 0, contentWindow: { focus: () => window_focus_calls.push("window") } });
  with_sent_messages(() => page.run("focus"));
  assert.deepEqual(page.calls, ["focus"]);
  assert.deepEqual(window_focus_calls, ["window"]);
});

test("a focus on a frame marks the entry and asks for the one-time cue, a here pick marks the entry only, and a link marks nothing", () => {
  const focused = with_sent_messages(() => frame({ tabIndex: 0 }).run("focus"));
  assert.deepEqual(focused, [{ type: "frame_cue", toast: true }]);
  assert.deepEqual(with_sent_messages(() => frame({ tabIndex: 0 }).run("here")), [{ type: "frame_cue", toast: false }]);
  assert.deepEqual(with_sent_messages(() => fixture("a", { href: "https://example.com/" }).run("focus")), []);
});

test("copy_image and download send the picture address to the background", () => {
  const image = fixture("img", { currentSrc: "https://example.com/cat.png", src: "https://example.com/cat.png" });
  image.run("copy_image");
  image.run("download");
  assert.deepEqual(image.images, [{ action: "copy_image", address: "https://example.com/cat.png" }, { action: "download", address: "https://example.com/cat.png" }]);
});

test("download sends the href of a link", () => {
  const link = fixture("a", { href: "https://example.com/file.zip" });
  link.run("download");
  assert.deepEqual(link.images, [{ action: "download", address: "https://example.com/file.zip" }]);
});

test("copy_image and download refuse an element with no address, and send nothing", () => {
  for (const address of [{}, { currentSrc: "blob:https://example.com/1", src: "blob:https://example.com/1" }, { src: "data:image/png;base64," + "A".repeat(9000) }]) {
    const image = fixture("img", address);
    assert.deepEqual(image.run("copy_image"), { ok: false, message: "This element has no web address" });
    assert.deepEqual(image.run("download"), { ok: false, message: "This element has no web address" });
    assert.deepEqual(image.images, []);
  }
});

// A window with the screen place Firefox gives it, and the top window it sits in.
function screen_window(place: { x: number; y: number }, top?: object) {
  const win: Record<string, unknown> = { mozInnerScreenX: place.x, mozInnerScreenY: place.y, scrollX: 0, scrollY: 0 };
  win.top = top ?? win;
  return win;
}
const box_in = (win: unknown, box: { x: number; y: number; width: number; height: number }) => ({ localName: "div", ownerDocument: { defaultView: win }, getBoundingClientRect: () => ({ toJSON: () => ({ ...box }) }) });

test("a screenshot sends the box of the element on the top page, scrolled and through the frames that hold it", () => {
  const top = screen_window({ x: 100, y: 200 });
  top.scrollX = 30;
  top.scrollY = 4000;
  const frame = screen_window({ x: 150, y: 260 }, top);
  const sent: unknown[] = [];
  const deps = { image_action: (request: unknown) => sent.push(request) } as never;
  perform("screenshot", box_in(top, { x: 5, y: 6, width: 70, height: 80 }) as never, deps);
  perform("screenshot_file", box_in(frame, { x: 5, y: 6, width: 70, height: 80 }) as never, deps);
  assert.deepEqual(sent, [
    { action: "screenshot", rect: { x: 35, y: 4006, width: 70, height: 80 } },
    { action: "screenshot_file", rect: { x: 85, y: 4066, width: 70, height: 80 } },
  ]);
});

test("a screenshot in a frame of another site is refused and sends nothing", () => {
  const top = { get mozInnerScreenX(): number { throw new DOMException("Permission denied", "SecurityError"); } };
  const win = screen_window({ x: 0, y: 0 }, top);
  const sent: unknown[] = [];
  const answer = perform("screenshot", box_in(win, { x: 0, y: 0, width: 5, height: 5 }) as never, { image_action: (request: unknown) => sent.push(request) } as never);
  assert.deepEqual(answer, { ok: false, message: "Not in a frame of another site" });
  assert.deepEqual(sent, []);
});

const PRESS = ["pointerdown", "mousedown", "focus", "pointerup", "mouseup"];

test("double_click sends two presses with click counts 1 and 2, a click after each, then dblclick", () => {
  const sent: { type: string; detail?: number }[] = [];
  const page = fixture("div", { dispatchEvent: (event: { type: string; detail?: number }) => { sent.push(event); return true; } });
  page.run("double_click");
  assert.deepEqual(sent.map((event) => event.type), ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointerdown", "mousedown", "pointerup", "mouseup", "click", "pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick"]);
  assert.deepEqual(sent.filter((event) => /^(mouse(down|up)|click|dblclick)$/.test(event.type)).map((event) => event.detail), [1, 1, 1, 2, 2, 2, 2]);
  assert.deepEqual(sent.filter((event) => event.type.startsWith("pointer")).map((event) => event.detail), Array(6).fill(undefined));
  assert.deepEqual(sent.slice(0, 3).map((event) => event.detail), [undefined, undefined, 0]);
});

test("double_click gives the focus on each press and calls click() never", () => {
  const page = fixture("div", { click: () => page_calls.push("native-click") });
  const page_calls = page.calls;
  page.run("double_click");
  assert.equal(page.calls.filter((call) => call === "focus").length, 2);
  assert.equal(page.calls.filter((call) => call === "click").length, 2);
  assert.equal(page.calls.filter((call) => call === "native-click").length, 0);
});

test("word_range_at finds the word at its start, middle and end, and nothing between non-words", () => {
  const text = "say hello, world";
  assert.deepEqual(word_range_at(text, 4), [4, 9]);
  assert.deepEqual(word_range_at(text, 6), [4, 9]);
  assert.deepEqual(word_range_at(text, 8), [4, 9]);
  assert.deepEqual(word_range_at(text, 3), [0, 3]);
  assert.deepEqual(word_range_at(text, 9), [4, 9]);
  assert.deepEqual(word_range_at(text, 16), [11, 16]);
  assert.equal(word_range_at(text, 10), undefined);
  assert.equal(word_range_at("a  b", 2), undefined);
});

test("double_click selects the word under the middle of a text target and nothing on others", () => {
  const steps: string[] = [];
  const text = { nodeType: 3, data: "say hello  there" };
  const selection = { removeAllRanges: () => steps.push("clear"), addRange: (range: { start: number; end: number }) => steps.push(`add ${range.start} ${range.end}`) };
  Object.assign(globalThis, { Node: { TEXT_NODE: 3 } });
  const document_with = (node: unknown, offset = 4) => ({
    caretPositionFromPoint: (x: number, y: number) => (steps.push(`point ${x} ${y}`), { offsetNode: node, offset }),
    createRange: () => { const range = { start: 0, end: 0, setStart: (_n: unknown, at: number) => { range.start = at; }, setEnd: (_n: unknown, at: number) => { range.end = at; } }; return range; },
    defaultView: { getSelection: () => selection },
  });
  fixture("p", { ownerDocument: document_with(text), contains: (node: unknown) => node === text }).run("double_click");
  assert.deepEqual(steps, ["point 60 40", "clear", "add 4 9"]);
  steps.length = 0;
  fixture("div", { ownerDocument: document_with({ nodeType: 1 }), contains: () => true }).run("double_click");
  fixture("input", { type: "text", ownerDocument: document_with(text), contains: () => true }).run("double_click");
  fixture("p", { ownerDocument: document_with(text), contains: () => false }).run("double_click");
  const editable_text = { nodeType: 3, data: "say hello", parentElement: { isContentEditable: true } };
  fixture("div", { ownerDocument: document_with(editable_text), contains: () => true }).run("double_click");
  fixture("p", { ownerDocument: document_with(text, 10), contains: () => true }).run("double_click");
  assert.deepEqual(steps.filter((step) => !step.startsWith("point")), []);
});

test("is_inside_link is true for a link and for its children", () => {
  const node = (matches: boolean, parent: unknown = null, host: unknown = null) => ({ matches: () => matches, parentElement: parent, parentNode: host ? { host } : null });
  assert.equal(is_inside_link(node(true) as never), true);
  assert.equal(is_inside_link(node(false, node(true)) as never), true);
  assert.equal(is_inside_link(node(false, null, node(true)) as never), true);
  assert.equal(is_inside_link(node(false, node(false)) as never), false);
});

test("a click pick in a shadow root enters the host and the target", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const host = fixture("div");
  const inner = fixture("button");
  Object.assign(inner.element, { parentElement: null, getRootNode: () => ({ host: host.element }) });
  inner.run("here");
  assert.deepEqual(host.calls.filter((type) => type.endsWith("enter")), ["pointerenter", "mouseenter"]);
  assert.deepEqual(inner.calls.filter((type) => type.endsWith("enter")), ["pointerenter", "mouseenter"]);
});

test("hovering an item after a copy pick inside the hovered menu still enters it", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const { menu, item } = tree();
  menu.run("hover");
  item.run("copy");
  assert.deepEqual(item.calls.filter((type) => type.endsWith("enter")), []);
  item.run("hover");
  assert.deepEqual(item.calls.filter((type) => type.endsWith("enter")), ["pointerenter", "mouseenter"]);
  assert.equal(menu.calls.filter((type) => type === "mouseenter").length, 1);
  unhover();
});

const count = (calls: string[], type: string) => calls.filter((call) => call === type).length;

test("two click picks on siblings inside one menu enter the menu once", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const { menu, item } = tree();
  const sibling = fixture("a", { href: "https://example.com/2", parentElement: menu.element });
  item.run("here");
  sibling.run("here");
  assert.equal(count(menu.calls, "mouseenter"), 1);
  assert.equal(count(item.calls, "mouseenter"), 1);
  assert.equal(count(sibling.calls, "mouseenter"), 1);
  unhover();
});

test("a click pick on an item a copy pick recorded sends the item's missing enter events", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const { menu, item } = tree();
  menu.run("hover");
  item.run("copy");
  item.run("here");
  assert.deepEqual(item.calls.filter((type) => type.endsWith("enter")), ["pointerenter", "mouseenter"]);
  assert.equal(count(menu.calls, "mouseenter"), 1);
  item.run("hover");
  assert.equal(count(item.calls, "mouseenter"), 1);
  unhover();
});

test("a click pick on an item inside a hovered menu enters the item and not the menu again", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const { menu, item } = tree();
  menu.run("hover");
  item.run("here");
  assert.equal(count(menu.calls, "mouseenter"), 1);
  assert.equal(count(item.calls, "mouseenter"), 1);
  unhover();
});

test("a double-click pick enters its target and names where the pointer came from", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const { menu, outside } = tree();
  const related: unknown[] = [];
  Object.assign(outside.element, { dispatchEvent: (event: { type: string; relatedTarget: unknown }) => { outside.calls.push(event.type); if (event.type === "mouseover") related.push(event.relatedTarget); return true; } });
  menu.run("hover");
  outside.run("double_click");
  assert.deepEqual(outside.calls.slice(0, 4), ["pointerover", "pointerenter", "mouseover", "mouseenter"]);
  assert.deepEqual(related, [menu.element]);
  unhover();
});

test("after a click pick, Escape and the next pick each leave the clicked target once", async () => {
  const { unhover } = await import("../../src/content/lib/hover.ts");
  unhover();
  const escaped = fixture("button");
  escaped.run("here");
  unhover();
  unhover();
  assert.deepEqual(escaped.calls.filter((type) => LEAVE.includes(type)), LEAVE);
  const clicked = fixture("button");
  const next = fixture("button");
  clicked.run("here");
  next.run("here");
  next.run("copy");
  assert.deepEqual(clicked.calls.filter((type) => LEAVE.includes(type)), LEAVE);
  unhover();
});

test("enter_media refuses a video of another frame, audio and a non-video, and pins nothing", () => {
  const document = { id: "this frame" };
  (globalThis as Record<string, unknown>).document = document;
  const window_stub: Record<string, unknown> = {};
  (globalThis as Record<string, unknown>).window = window_stub;
  const in_frame = { localName: "video", ownerDocument: { id: "child frame" } };
  assert.deepEqual(perform("enter_media", in_frame as never, {} as never), { ok: false, message: "Start media mode in that frame first" });
  for (const localName of ["div", "audio"]) assert.deepEqual(perform("enter_media", { localName, ownerDocument: document } as never, {} as never), { ok: false, message: "Not a video" }, localName);
  assert.equal(window_stub.desertfox_pin, undefined);
  delete (globalThis as Record<string, unknown>).document;
  delete (globalThis as Record<string, unknown>).window;
});

test("copy strips the tracking of a link address, but not the text of an element with none", () => {
  const strip = (address: string) => address.replace(/\?utm=1$/, "");
  const copied: string[] = [];
  const deps = { copy: (text: string) => void copied.push(text), strip_: strip } as never;
  perform("copy", { localName: "a", href: "https://a.com/p?utm=1", textContent: "t?utm=1", click() {}, focus() {}, remove() {} } as never, deps);
  perform("copy", { localName: "span", textContent: "t?utm=1", click() {}, focus() {}, remove() {} } as never, deps);
  assert.deepEqual(copied, ["https://a.com/p", "t?utm=1"]);
});

test("focus draws no mark while the page's focus style transitions", (context) => {
  const page = marked_fixture(false, context);
  Object.assign(page.element, { getAnimations: () => [{}] });
  const marked: unknown[] = [];
  perform("focus", page.element as never, { ...NO_DEPS, mark_: (target) => marked.push(target) });
  assert.deepEqual(marked, []);
});

const RIGHT_CLICK = ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointerdown", "mousedown", "pointerup", "mouseup", "contextmenu"];

function menu_page(answer?: unknown, { clips, ...extra }: Record<string, unknown> = {}) {
  const sent: { type: string; button?: number; clientX?: number; clientY?: number }[] = [];
  const asked: { x: number; y: number }[] = [];
  const page = fixture("a", { href: "https://example.com/", dispatchEvent: (event: { type: string }) => { sent.push(event); return true; }, ...extra });
  const context_menu_ = (at: { x: number; y: number }) => (asked.push(at), Promise.resolve(answer));
  const deps = { open_link_: () => undefined, copy: () => undefined, strip_: (address: string) => address, image_action: () => undefined, start_mode_: () => undefined, ...(clips ? { clips_of_: () => clips } : {}), ...(answer === "none" ? {} : { context_menu_ }) };
  return { sent, asked, run: () => perform("context_menu", page.element as never, deps as never) };
}

test("context_menu without a module sends the right-click sequence at the center, with button 2 and no click", async () => {
  const page = menu_page("none");
  await page.run();
  assert.deepEqual(page.sent.map((event) => event.type), RIGHT_CLICK);
  assert.deepEqual(page.sent.slice(4).map((event) => event.button), [2, 2, 2, 2, 2]);
  assert.deepEqual([page.sent[8]!.clientX, page.sent[8]!.clientY], [60, 40]);
});

test("context_menu sends the center to the module and sends no event of its own when the menu opened", async () => {
  const page = menu_page({ ok: true });
  await page.run();
  assert.deepEqual(page.asked, [{ x: 60, y: 40 }]);
  assert.deepEqual(page.sent.map((event) => event.type), []);
});

test("context_menu falls back to the page's own event after a refusal, and sends nothing after an unanswered request", async () => {
  const refused = menu_page({ ok: false, message: "Firefox protects this page", fall_back: true });
  await refused.run();
  assert.deepEqual(refused.sent.map((event) => event.type), RIGHT_CLICK);
  const unanswered = menu_page({ ok: false, message: "Needs the browser module", fall_back: false });
  assert.deepEqual(await unanswered.run(), { ok: false, message: "Needs the browser module", fall_back: false });
  assert.deepEqual(unanswered.sent, []);
});

test("context_menu sends the visible middle of a block taller than the viewport", async () => {
  const win = { innerWidth: 800, innerHeight: 600 };
  const page = menu_page({ ok: true }, { ownerDocument: { defaultView: win }, getBoundingClientRect: () => ({ left: 100, top: -500, width: 200, height: 4000 }), getClientRects: () => [{ left: 100, top: -500, right: 300, bottom: 3500 }] });
  Object.assign(globalThis, { window: win });
  await page.run();
  delete (globalThis as Record<string, unknown>).window;
  assert.deepEqual(page.asked, [{ x: 200, y: 300 }]);
});

test("context_menu maps the point of an element in a same-site frame into the viewport of the frame that runs the code", async () => {
  const mine = { innerWidth: 800, innerHeight: 600, mozInnerScreenX: 100, mozInnerScreenY: 200 };
  const inner = { innerWidth: 300, innerHeight: 200, mozInnerScreenX: 130, mozInnerScreenY: 250 };
  Object.assign(globalThis, { window: mine });
  const page = menu_page({ ok: true }, { ownerDocument: { defaultView: inner } });
  await page.run();
  delete (globalThis as Record<string, unknown>).window;
  assert.deepEqual(page.asked, [{ x: 60 + 30, y: 40 + 50 }]);
});

test("context_menu falls back when the background gives no answer", async () => {
  const page = menu_page(undefined);
  await page.run();
  assert.deepEqual(page.sent.map((event) => event.type), RIGHT_CLICK);
});

test("context_menu sends a point on the part of a link that an overflow ancestor leaves showing", async () => {
  const link_lines = [{ left: 0, top: 10, right: 400, bottom: 30 }];
  const page = menu_page({ ok: true }, { getClientRects: () => link_lines, clips: [{ left: 300, top: -Infinity, right: 340, bottom: Infinity }] });
  await page.run();
  assert.deepEqual(page.asked, [{ x: 320, y: 20 }]);
});
