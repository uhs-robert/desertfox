import assert from "node:assert/strict";
import { test } from "node:test";
import { create_match_target, link_around } from "../../../src/content/caret/match_target.ts";

type FakeNode = { name: string; parentNode?: FakeNode; assignedSlot?: FakeNode; host?: FakeNode; ownerDocument?: unknown; matches?: (selector: string) => boolean };

function fake_page() {
  const own_document = {};
  const calls: string[] = [];
  const opened: string[] = [];
  const facts = { mode: "normal", focused: undefined as unknown, pressed: 0, may_focus: true };
  // Real event targets, so an ended watch takes its listeners with it.
  const window_events = new EventTarget();
  Object.assign(globalThis, { document: own_document, window: window_events });
  const events_of = (target: EventTarget) => ({ addEventListener: target.addEventListener.bind(target), dispatchEvent: target.dispatchEvent.bind(target) });
  const box = (name: string, parentNode?: FakeNode): FakeNode & Record<string, unknown> => ({ name, ...(parentNode && { parentNode }), ownerDocument: own_document, matches: () => false, blur: () => (calls.push(`blur ${name}`), (facts.focused = undefined)) });
  const link = (name: string, href = `/${name}`, { focusable = true, owner = own_document as unknown } = {}) => ({
    ...box(name),
    ...events_of(new EventTarget()),
    ownerDocument: owner,
    baseURI: "https://site.test/",
    matches: (selector: string) => selector.includes("a[href]"),
    getAttribute: () => href,
    click: () => calls.push(`click ${name}`),
    focus: (options: unknown) => (calls.push(`focus ${name} ${JSON.stringify(options)}`), focusable && (facts.focused = found_nodes.get(name))),
  });
  const found_nodes = new Map<string, unknown>();
  const add = <Kind extends { name: string }>(node: Kind) => (found_nodes.set(node.name, node), node);
  type Take = (target?: unknown, focus?: (options: unknown) => void, click?: () => void) => void;
  const asked: { node: unknown; take: Take; end: () => void }[] = [];
  const run_command_ = ((_id: string, _bundle: string, args: { node: unknown; take: Take }) => new Promise((resolve) => asked.push({ ...args, end: () => resolve({ ok: true }) }))) as never;
  // A box the page made clickable by script. It takes the focus only with a tabindex, and a real one is a link or a button.
  const control = (name: string, { native = false }: { native?: boolean } = {}) => {
    const attributes = new Set<string>();
    const node = {
      ...box(name),
      ...events_of(new EventTarget()),
      matches: (selector: string) => native && selector.includes("button"),
      hasAttribute: (attribute: string) => attributes.has(attribute),
      setAttribute: (attribute: string) => void attributes.add(attribute),
      removeAttribute: (attribute: string) => void attributes.delete(attribute),
      attributes,
      removeEventListener: () => {},
    };
    // The hints bundle answers the last question.
    const answer = () => {
      const { take, end } = asked.at(-1)!;
      take(node, () => void ((native || attributes.has("tabindex")) && (facts.focused = node)), () => void calls.push(`click ${name}`));
      end();
    };
    return Object.assign(node, { answer });
  };
  const host: Parameters<typeof create_match_target>[0] = { run_command_, get_mode: () => facts.mode as never, focused_: () => facts.focused as never, pressed_keys_: () => facts.pressed };
  const follow = create_match_target(host, (url) => void opened.push(url));
  // True when the key was taken from the page.
  const press = (fields: Record<string, unknown> = {}): boolean => {
    let taken = 0;
    const event = new Event("keydown");
    for (const [name, value] of Object.entries({ key: "Enter", isTrusted: true, preventDefault: () => taken++, stopImmediatePropagation: () => taken++, ...fields })) Object.defineProperty(event, name, { value });
    window_events.dispatchEvent(event);
    return taken === 2;
  };
  return { box, link: (...args: Parameters<typeof link>) => add(link(...args)), control, asked, follow: ((node?: unknown, lands_by_enter?: boolean) => follow(node as Node, () => facts.may_focus, lands_by_enter)) as (node?: unknown, lands_by_enter?: boolean) => void, press, host, calls, opened, facts };
}

test("the climb finds a link around the text, around a shadow host and around the slot that shows the text", () => {
  const page = fake_page();
  const link = page.link("a");
  const of = (node: unknown) => link_around(node as Node) as unknown;
  assert.equal(of({ name: "text", parentNode: page.box("b", link) }), link);
  assert.equal(of({ name: "text", parentNode: { name: "root", host: page.box("host", link) } }), link);
  assert.equal(of({ name: "text", parentNode: page.box("host"), assignedSlot: page.box("slot", link) }), link);
  assert.equal(of({ name: "text", parentNode: page.box("p", { name: "document" }) }), undefined);
  assert.equal(of(undefined), undefined);
});

test("a link takes the focus with its ring and no scroll, and a match outside any link blurs it", () => {
  const page = fake_page();
  const link = page.link("a");
  page.follow({ ownerDocument: globalThis.document, parentNode: link });
  assert.equal(page.facts.focused, link);
  assert.deepEqual(page.calls, ['focus a {"preventScroll":true,"focusVisible":true}']);
  page.follow({ ownerDocument: globalThis.document, parentNode: page.box("p") });
  assert.equal(page.facts.focused, undefined);
});

test("a link that refuses the focus or sits in a frame leaves no old link focused, and a field keeps the focus", () => {
  for (const next of [{ focusable: false }, { owner: {} }]) {
    const page = fake_page();
    page.follow(page.link("old"));
    page.follow(page.link("next", "/next", next));
    assert.equal(page.facts.focused, undefined);
    assert.equal(page.press({ shiftKey: true }), false);
  }
  const page = fake_page();
  const field = (page.facts.focused = page.box("input"));
  page.follow({ ownerDocument: globalThis.document, parentNode: page.box("p") });
  assert.equal(page.facts.focused, field);
});

test("Shift+Enter opens the link in the background, and every other Enter is Firefox's", () => {
  const page = fake_page();
  page.follow(page.link("a"));
  assert.equal(page.press({ shiftKey: true }), true);
  assert.deepEqual(page.opened, ["https://site.test/a"]);
  for (const fields of [{}, { ctrlKey: true }, { ctrlKey: true, shiftKey: true }, { altKey: true, shiftKey: true }, { metaKey: true, shiftKey: true }, { key: "a", shiftKey: true }, { shiftKey: true, isTrusted: false }]) assert.equal(page.press(fields), false, JSON.stringify(fields));
  assert.equal(page.opened.length, 1);
});

test("the repeats of a held Enter are dropped and open nothing", () => {
  const page = fake_page();
  page.follow(page.link("a"));
  assert.equal(page.press({ repeat: true }), true);
  assert.equal(page.press({ repeat: true, shiftKey: true }), true);
  assert.deepEqual(page.opened, []);
});

test("Shift+Enter stays Firefox's on a link the search did not focus, and in ignore mode", () => {
  const page = fake_page();
  page.follow(page.link("a"));
  page.facts.mode = "ignore";
  assert.equal(page.press({ shiftKey: true }), false);
  page.facts.mode = "normal";
  page.facts.focused = page.link("tabbed");
  assert.equal(page.press({ shiftKey: true }), false);
  assert.deepEqual(page.opened, []);
});

test("Shift+Enter clicks a link with no address to open", () => {
  const page = fake_page();
  page.follow(page.link("a", "javascript:void(0)"));
  assert.equal(page.press({ shiftKey: true }), true);
  assert.deepEqual(page.opened, []);
  assert.equal(page.calls.at(-1), "click a");
});

test("a link that lost its focus for good is forgotten, and one behind another window is not", () => {
  const page = fake_page();
  const link = page.link("a");
  page.follow(link);
  link.dispatchEvent(new Event("blur"));
  assert.equal(page.press({ shiftKey: true }), true, "another window made the link forgotten");
  page.facts.focused = undefined;
  link.dispatchEvent(new Event("blur"));
  page.facts.focused = link;
  assert.equal(page.press({ shiftKey: true }), false);
  assert.equal(page.host.match_target_, undefined);
});

test("no match takes the focus off the search's own link, and off no other", () => {
  const page = fake_page();
  page.follow(page.link("a"));
  page.follow();
  assert.equal(page.facts.focused, undefined);
  assert.equal(page.host.match_target_, undefined);
  const tabbed = (page.facts.focused = page.link("tabbed"));
  page.follow();
  assert.equal(page.facts.focused, tabbed);
});

test("item mode gets the link on a new key press while it has the focus, and nothing from a held Enter", () => {
  const page = fake_page();
  const link = page.link("a");
  page.follow();
  page.follow(link, true);
  assert.throws(() => page.host.match_target_!(), { message: "" });
  page.facts.pressed++;
  assert.equal(page.host.match_target_!(), link);
  page.facts.mode = "item";
  assert.equal(page.press({ shiftKey: true }), true);
  page.follow(link);
  assert.equal(page.host.match_target_!(), link, "n landed after the Enter behind it was pressed");
  // An item key ran.
  page.host.match_target_ = undefined;
  assert.equal(page.press({ shiftKey: true }), false);
});

test("in item mode a match outside any link blurs only the link the search still holds", () => {
  const page = fake_page();
  page.facts.mode = "item";
  const link = page.link("a");
  const text = { ownerDocument: globalThis.document, parentNode: page.box("p") };
  page.follow(link);
  page.follow(text);
  assert.equal(page.facts.focused, undefined);
  page.follow(link);
  // A move drew the box on the item of that link.
  page.host.match_target_ = undefined;
  page.follow(text);
  assert.equal(page.facts.focused, link);
  page.facts.mode = "normal";
  page.follow(text);
  assert.equal(page.facts.focused, undefined);
});

test("a second match in the same link keeps it, and arms it again after an item key", () => {
  const page = fake_page();
  const link = page.link("a");
  page.follow(link);
  page.host.match_target_ = undefined;
  page.follow(link);
  assert.equal(page.facts.focused, link);
  assert.equal(page.press({ shiftKey: true }), true);
  assert.equal(page.opened.length, 1, "two listeners answered");
});

test("what the hints bundle names takes the focus, and Enter clicks it unless Firefox does", () => {
  for (const [native, taken] of [[false, true], [true, false]] as const) {
    const page = fake_page();
    const target = page.control("target", { native });
    const text = { parentNode: page.box("span"), ownerDocument: globalThis.document };
    page.follow(text);
    assert.equal(page.asked[0]!.node, text);
    assert.equal(page.facts.focused, undefined);
    target.answer();
    assert.equal(page.facts.focused, target);
    assert.equal(page.press({ repeat: true }), true, "a held Enter reached the target");
    assert.equal(page.press({ shiftKey: true }), false, "Shift+Enter was taken from an element that is no link");
    assert.equal(page.press(), taken);
    assert.deepEqual(page.calls, taken ? ["click target"] : []);
  }
});

test("a box that takes no focus of its own gets a tabindex only while it holds the focus", () => {
  const page = fake_page();
  const target = page.control("card");
  page.follow({ ownerDocument: globalThis.document });
  target.answer();
  assert.deepEqual([...target.attributes], ["tabindex"]);
  target.dispatchEvent(new Event("blur"));
  assert.deepEqual([...target.attributes], ["tabindex"], "another window took the tabindex");
  page.facts.focused = undefined;
  target.dispatchEvent(new Event("blur"));
  assert.deepEqual([...target.attributes], []);
  assert.equal(page.host.match_target_, undefined);
});

test("an answer that comes after a newer match, an item move or a mode change focuses nothing", () => {
  const late: ((page: ReturnType<typeof fake_page>) => void)[] = [(page) => page.follow(), (page) => void (page.host.match_target_ = undefined), (page) => void (page.facts.may_focus = false)];
  for (const overtake of late) {
    const page = fake_page();
    page.follow({ ownerDocument: globalThis.document });
    overtake(page);
    page.control("target", { native: true }).answer();
    assert.equal(page.facts.focused, undefined);
  }
});

test("a link the site takes out of the hints loses the focus again, and a control in a link wins over it", () => {
  const page = fake_page();
  page.follow(page.link("a"));
  page.asked[0]!.take();
  assert.equal(page.facts.focused, undefined);
  assert.equal(page.host.match_target_, undefined);
  page.follow(page.link("b"));
  const inner = page.control("inner");
  inner.answer();
  assert.equal(page.facts.focused, inner);
  assert.equal(page.press(), true);
  assert.equal(page.calls.at(-1), "click inner");
});

test("an Enter of item mode waits for the answer, and gets nothing when the match is plain text", async () => {
  const page = fake_page();
  page.facts.mode = "item";
  page.follow({ ownerDocument: globalThis.document });
  const waiting = page.host.match_target_!();
  const target = page.control("target");
  target.answer();
  assert.equal(await waiting, target);
  page.follow({ ownerDocument: globalThis.document });
  page.asked.at(-1)!.take();
  assert.equal(page.host.match_target_, undefined);
});

test("a later press gets the target each time it asks, and so does a macro step right after a landing", () => {
  const page = fake_page();
  const link = page.link("a");
  page.follow(link);
  page.facts.pressed++;
  assert.equal(page.host.match_target_!(), link);
  assert.equal(page.host.match_target_!(), link, "the first ask used up the press");
  // A macro steps on with no key pressed.
  page.follow(page.link("b"));
  assert.ok(page.host.match_target_!());
});

const plain_text = (page: ReturnType<typeof fake_page>) => ({ parentNode: page.box("span"), ownerDocument: globalThis.document });
const outcome_of = (waiting: unknown) => Promise.resolve(waiting).then((target) => ({ target }), (error: Error) => ({ refused: error.message }));

// An Enter of item mode that waits on match A, whose answer `answer_a` gives.
function enter_waiting_on_a() {
  const page = fake_page();
  page.facts.mode = "item";
  const a = page.control("a", { native: true });
  page.follow(plain_text(page));
  page.facts.pressed++;
  const waiting = outcome_of(page.host.match_target_!());
  const { take, end } = page.asked[0]!;
  return { page, a, waiting, answer_a: () => (take(a, () => void (page.facts.focused = a)), end()), fail_a: end };
}
const next_turn = () => new Promise((resolve) => setImmediate(resolve));

test("an Enter that waits for a match does nothing once n moved on, whichever answer comes first", async () => {
  for (const order of ["a link", "newer first", "older first", "older never"]) {
    const { page, waiting, answer_a, fail_a } = enter_waiting_on_a();
    const b = page.control("b", { native: true });
    if (order === "a link") page.follow(page.link("b_link"));
    else page.follow(plain_text(page));
    if (order === "newer first") b.answer();
    if (order === "older never") (b.answer(), fail_a());
    else answer_a();
    await next_turn();
    if (order === "older first") b.answer();
    assert.deepEqual(await waiting, { refused: "" }, order);
    assert.equal((page.facts.focused as { name: string }).name, order === "a link" ? "b_link" : "b", order);
  }
});

test("an Enter that waits for a match does nothing once j, Escape or a new mode came, and the next Enter is the item's", async () => {
  const overtakes: [string, (page: ReturnType<typeof fake_page>) => void][] = [
    ["j or Escape", (page) => void (page.host.match_target_ = undefined)],
    ["a new mode", (page) => void (page.facts.may_focus = false)],
    ["a click on another control", (page) => void (page.facts.focused = page.control("other"))],
  ];
  for (const [name, overtake] of overtakes) {
    const { page, a, waiting, answer_a } = enter_waiting_on_a();
    overtake(page);
    answer_a();
    assert.deepEqual(await waiting, { refused: "" }, name);
    assert.notEqual(page.facts.focused, a, name);
    assert.equal(page.host.match_target_, undefined, name);
  }
});

test("a new Enter after the n waits for the newer match and gets its target", async () => {
  const { page, waiting, answer_a } = enter_waiting_on_a();
  page.follow(plain_text(page));
  page.facts.pressed++;
  const second = outcome_of(page.host.match_target_!());
  answer_a();
  const b = page.control("b", { native: true });
  b.answer();
  assert.deepEqual(await waiting, { refused: "" });
  assert.deepEqual(await second, { target: b });
});

test("when the hints bundle never answers, a waiting Enter falls back to the item", async () => {
  const { waiting, fail_a } = enter_waiting_on_a();
  fail_a();
  assert.deepEqual(await waiting, { target: undefined });
});

test("a late answer leaves the focus on a control the user took meanwhile", () => {
  const page = fake_page();
  page.follow(plain_text(page));
  const other = (page.facts.focused = page.control("other", { native: true }));
  page.control("a", { native: true }).answer();
  assert.equal(page.facts.focused, other);
});

test("the blur that plain text gives an old link does not count as a focus change", () => {
  const page = fake_page();
  page.follow(page.link("old"));
  page.follow(plain_text(page));
  const target = page.control("a", { native: true });
  target.answer();
  assert.equal(page.facts.focused, target);
});

test("a dropped answer that no Enter waits for leaves no unhandled rejection", async () => {
  const unhandled: unknown[] = [];
  const note = (reason: unknown) => void unhandled.push(reason);
  process.on("unhandledRejection", note);
  try {
    const page = fake_page();
    page.follow(plain_text(page));
    page.follow(plain_text(page));
    for (const { take, end } of page.asked) (take(page.control("a", { native: true }), () => {}), end());
    await next_turn();
    await next_turn();
  } finally {
    process.off("unhandledRejection", note);
  }
  assert.deepEqual(unhandled, []);
});

test("an Enter that waits does nothing when n lands between its match's answer and the end of the request", async () => {
  for (const found of ["a target", "plain text"]) for (const newer of ["a link", "a pending match"]) {
    const { page, a, waiting, fail_a } = enter_waiting_on_a();
    if (found === "a target") page.asked[0]!.take(a, () => void (page.facts.focused = a));
    else page.asked[0]!.take();
    page.follow(newer === "a link" ? page.link("b") : plain_text(page));
    fail_a();
    assert.deepEqual(await waiting, { refused: "" }, `${found}, ${newer}`);
  }
});

test("an Enter that waits gets the item when its own match is plain text", async () => {
  const { page, waiting, fail_a } = enter_waiting_on_a();
  page.asked[0]!.take();
  fail_a();
  assert.deepEqual(await waiting, { target: undefined });
});
