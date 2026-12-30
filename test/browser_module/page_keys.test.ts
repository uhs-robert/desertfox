// The page keys feature (browser_module/desertfox-page-keys.js): the frame script's page logic on a small fake DOM, and the parent's two kinds, `page_headings.read` and `page_heading.go`. The keys that send the frame script its messages are in commands.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { create_firefox, FEATURE_FILE, PAGE_KEYS_FILE, source_of } from "./fake_firefox.ts";
import { El, Page } from "./page_keys_dom.ts";
import type { Box } from "./page_keys_dom.ts";

const PREFIX = "desertfox-browser-module:";
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

const at = (top: number, height = 20): Box => ({ left: 0, top, width: 200, height });
const element = (local_name: string, top: number, attrs: Record<string, string> = {}, text = "", props: Partial<El> = {}) => Object.assign(new El(local_name, attrs, null, text), { box: at(top) }, props);
const heading = (level: number, top: number, text = `Heading ${level} at ${top}`) => element(`h${level}`, top, {}, text);
const paragraph = (top: number, text = "A paragraph of running text that is long enough to count as a stop.") => element("p", top, {}, text);

const SAME_ORIGIN = { equals: (other: unknown) => other === SAME_ORIGIN };
const OTHER_ORIGIN = { equals: (other: unknown) => other === OTHER_ORIGIN };

// The frame script as Firefox runs it in one tab, over `page`. `send` is what it sends the parent.
function frame_world(build: (page: Page) => void, { inner = 7, enabled = true } = {}) {
  const page = new Page();
  build(page);
  const firefox = create_firefox({ extra_files: { [PAGE_KEYS_FILE]: source_of(PAGE_KEYS_FILE) } });
  firefox.start_extension();
  firefox.make_window().load();
  const url = firefox.frame_scripts.find((each) => decodeURIComponent(each).includes(`${PREFIX}page-ask`));
  assert.ok(url, "the feature loads its frame script");
  const listeners = new Map<string, ((message: { data: unknown }) => void)[]>();
  const events = new Map<string, ((event: unknown) => void)[]>();
  const sent: { name: string; data: Record<string, unknown> }[] = [];
  const executed: string[] = [];
  const document = {
    get activeElement() {
      return page.active;
    },
    body: page.body,
    documentElement: page.root,
    querySelectorAll: (selector: string) => page.root.querySelectorAll(selector),
    nodePrincipal: SAME_ORIGIN,
    elementFromPoint: () => null,
    execCommand: (name: string, _ui: boolean, text: string) => {
      executed.push(`${name}:${text}`);
      return page.exec_result;
    },
  };
  const content = {
    document,
    innerWidth: page.inner_width,
    innerHeight: page.inner_height,
    getComputedStyle: () => ({ position: "static", overflowY: "visible", scrollMarginTop: "0px", scrollPaddingTop: "0px", visibility: "visible" }),
    getSelection: () => ({ focusNode: page.selection_node }),
    windowGlobalChild: { innerWindowId: inner },
    InputEvent: class {},
    window_focuses: 0,
    focus() {
      this.window_focuses++;
    },
  };
  page.view = content;
  const context = vm.createContext({
    Services: { prefs: { getBoolPref: () => enabled } },
    content,
    addEventListener: (type: string, listener: (event: unknown) => void) => events.set(type, [...(events.get(type) ?? []), listener]),
    addMessageListener: (name: string, listener: (message: { data: unknown }) => void) => listeners.set(name, [...(listeners.get(name) ?? []), listener]),
    sendAsyncMessage: (name: string, data: Record<string, unknown>) => sent.push({ name, data: plain(data) }),
  });
  vm.runInContext(decodeURIComponent(url.slice(url.indexOf(",") + 1)), context);
  const deliver = (name: string, data: unknown) => (listeners.get(`${PREFIX}${name}`) ?? []).forEach((listener) => listener({ data }));
  const key = (id: string, args: Record<string, unknown> = {}, patch: Record<string, unknown> = {}) => deliver("page-key", { id, args, inner, ...patch });
  const fire = (type: string, target: unknown) => (events.get(type) ?? []).forEach((listener) => listener({ target }));
  let next_req = 1;
  const ask = (name: string, fields: Record<string, unknown> = {}, inner_id = inner) => {
    const req = next_req++;
    deliver("page-ask", { name, req, inner: inner_id, ...fields });
    return sent.filter((message) => message.data["req"] === req).map((message) => message.data);
  };
  return { page, key, fire, ask, deliver, sent, executed, document, content };
}

const control = (local_name: string, top: number, attrs: Record<string, string> = {}, props: Partial<El> = {}) => element(local_name, top, attrs, "", props);

test("]i and [i walk the form controls in page order through shadow roots, from the focus, and stop at the ends", () => {
  const first = control("input", 10, { type: "text" });
  const second = control("button", 60);
  const inside = control("select", 0);
  const host = element("div", 100);
  const third = control("textarea", 200);
  const world = frame_world((page) => {
    host.page = page;
    page.add(first, control("input", 30, { type: "hidden" }), second, control("input", 80, { type: "checkbox" }, { disabled: true }), host, third, control("button", 300, {}, { visible: false }));
    host.attach_shadow(inside);
  });
  world.key("page.focus_field", { direction: "next", steps: 1 });
  assert.equal(world.page.active, first, "from the top of the view it starts at the first control");
  world.key("page.focus_field", { direction: "next", steps: 1 });
  assert.equal(world.page.active, second, "a hidden input is skipped");
  world.key("page.focus_field", { direction: "next", steps: 1 });
  assert.equal(world.page.active, inside, "a control of a shadow root comes at its host's place, and a disabled one is skipped");
  world.key("page.focus_field", { direction: "next", steps: 1 });
  assert.equal(world.page.active, third);
  world.key("page.focus_field", { direction: "next", steps: 1 });
  assert.equal(world.page.active, third, "past the last control nothing moves, and the invisible button is no stop");
  world.key("page.focus_field", { direction: "prev", steps: 2 });
  assert.equal(world.page.active, second, "a count moves that many controls");
  world.key("page.focus_field", { direction: "prev", steps: 9 });
  assert.equal(world.page.active, first, "a count past the first control stops on it");
  world.key("page.focus_field", { direction: "prev", steps: 1 });
  assert.equal(world.page.active, first, "before the first control nothing moves");
});

test("]i and [i enter a frame of the page's own origin and never a frame of another origin", () => {
  const same_field = control("input", 10, { type: "text" });
  const other_field = control("input", 20, { type: "text" });
  const same_frame = new El("iframe", {}, null);
  const other_frame = new El("iframe", {}, null);
  const same_doc = new El("html", {}, null);
  const other_doc = new El("html", {}, null);
  same_doc.append(same_field);
  other_doc.append(other_field);
  same_doc.nodePrincipal = SAME_ORIGIN;
  other_doc.nodePrincipal = OTHER_ORIGIN;
  same_frame.contentDocument = same_doc;
  other_frame.contentDocument = other_doc;
  const world = frame_world((page) => page.add(other_frame, same_frame));
  world.key("page.focus_field", { direction: "next", steps: 1 });
  world.key("page.focus_field", { direction: "next", steps: 1 });
  assert.equal(other_field.focused, 0, "a cross-origin frame is not read");
  assert.equal(same_field.focused > 0, true, "a same-origin frame is");
});

test("]l and [l focus the next and previous link and ignore anchors with no href", () => {
  const one = element("a", 10, { href: "https://one.example/" });
  const two = element("a", 60, { href: "https://two.example/" });
  const world = frame_world((page) => page.add(one, element("a", 30, { name: "top" }), two, control("input", 90)));
  world.key("page.focus_link", { direction: "next", steps: 1 });
  world.key("page.focus_link", { direction: "next", steps: 1 });
  assert.equal(world.page.active, two);
  world.key("page.focus_link", { direction: "prev", steps: 1 });
  assert.equal(world.page.active, one);
});

test("]h and [h move between headings from the top of the view, ]H and [H go to the ends, and a count steps further", () => {
  const h1 = heading(1, 0);
  const h2 = heading(2, 800);
  const h3 = heading(3, 1600);
  const h4 = heading(2, 2400);
  const world = frame_world((page) => page.add(h1, paragraph(100), h2, element("h2", 1000, { role: "presentation" }, "Not a heading"), element("h2", 1100, {}, ""), h3, element("div", 2000, { role: "heading", "aria-level": "5" }, "Role heading"), h4));
  const at_top = () => world.page.scrolls.at(-1)?.element;
  world.key("page.heading", { direction: "next", steps: 1 });
  assert.equal(at_top(), h2, "the heading at the top is passed, the next one scrolls to the top");
  assert.equal(world.page.scrolls.at(-1)?.block, "start");
  world.key("page.heading", { direction: "next", steps: 1 });
  assert.equal(at_top(), h3, "it steps from the heading it reached while that is on screen");
  world.key("page.heading", { direction: "next", steps: 2 });
  assert.equal(at_top(), h4, "a count of 2 skips the role=heading element");
  world.key("page.heading", { direction: "next", steps: 1 });
  assert.equal(at_top(), h4, "past the last heading nothing moves");
  world.key("page.heading", { direction: "prev", steps: 1 });
  assert.equal(world.page.scrolls.at(-1)?.element.innerText, "Role heading");
  world.key("page.heading", { direction: "first", steps: 4 });
  assert.equal(at_top(), h1, "first ignores the count");
  world.key("page.heading", { direction: "last", steps: 4 });
  assert.equal(at_top(), h4);
});

test("} and { move between headings and paragraphs of running text and skip navigation, forms and short captions", () => {
  const intro = paragraph(500);
  const next_heading = heading(2, 1000);
  const body = paragraph(1500);
  const world = frame_world((page) => {
    const nav = element("nav", 100);
    nav.append(Object.assign(paragraph(120), { page }));
    page.add(heading(1, 0), nav, element("p", 300, {}, "Skip to content"), intro, next_heading, element("footer", 1200), body);
    const footer = page.body.children.find((child) => child.localName === "footer")!;
    footer.append(paragraph(1250));
  });
  const reached = () => world.page.scrolls.at(-1)?.element;
  world.key("page.heading", { direction: "next_block", steps: 1 });
  assert.equal(reached(), intro, "a short caption and a paragraph in the navigation are no stops");
  world.key("page.heading", { direction: "next_block", steps: 1 });
  assert.equal(reached(), next_heading, "a heading is a stop of the block walk");
  world.key("page.heading", { direction: "next_block", steps: 1 });
  assert.equal(reached(), body, "a paragraph in the footer is skipped");
  world.key("page.heading", { direction: "prev_block", steps: 1 });
  assert.equal(reached(), next_heading);
});

test("zt, zz and zb align the heading a jump reached, then the focused element, and nothing when neither is there", () => {
  const h = heading(2, 800);
  const field = control("input", 300);
  const world = frame_world((page) => page.add(heading(1, 0), h, field));
  world.key("scroll.align", { position: "center" });
  assert.deepEqual(world.page.scrolls, [], "with nothing to align the key does nothing");
  world.key("page.heading", { direction: "next", steps: 1 });
  world.key("scroll.align", { position: "bottom" });
  assert.deepEqual(world.page.scrolls.at(-1), { element: h, block: "end" });
  world.key("scroll.align", { position: "center" });
  assert.deepEqual(world.page.scrolls.at(-1), { element: h, block: "center" });
  field.focus();
  world.fire("focusin", field);
  world.key("scroll.align", { position: "top" });
  assert.deepEqual(world.page.scrolls.at(-1), { element: field, block: "start" }, "a focus change after the jump takes over from the heading");
});

test("gi focuses the first visible text field, the one in view first, and ,b drops the focus and remembers the element", () => {
  const above = control("input", -400, { type: "text" });
  const in_view = control("textarea", 100);
  const no_box = control("input", 20, { type: "text" }, { box: { left: 0, top: 20, width: 0, height: 0 } });
  const world = frame_world((page) => page.add(control("input", 0, { type: "checkbox" }), above, no_box, in_view));
  world.key("page.focus_input");
  assert.equal(world.page.active, in_view);
  world.key("page.blur");
  assert.deepEqual([world.page.active, in_view.blurred], [null, 1]);
  world.key("page.blur");
  assert.equal(in_view.blurred, 1, "with nothing focused the key does nothing");
  world.key("page.focus_field", { direction: "prev", steps: 1 });
  assert.equal(world.page.active, above, "the walk goes on from the element the key dropped the focus from");
});

test("frame.exit blurs the frame element that holds the focus and focuses the window, and leaves a field of the page, or nothing, alone", () => {
  for (const name of ["iframe", "frame", "browser"]) {
    const frame = control(name, 10);
    const world = frame_world((page) => page.add(frame));
    world.page.active = frame;
    world.key("frame.exit");
    assert.deepEqual([frame.blurred, world.content.window_focuses], [1, 1], name);
  }
  const hosted = control("iframe", 10);
  const host = element("div", 50);
  const in_shadow = frame_world((page) => {
    host.page = page;
    page.add(host);
    host.attach_shadow(hosted);
  });
  Object.defineProperty(host.shadow!, "activeElement", { get: () => hosted });
  in_shadow.page.active = host;
  in_shadow.key("frame.exit");
  assert.deepEqual([hosted.blurred, in_shadow.content.window_focuses], [1, 1], "a frame in an open shadow root");
  const field = control("input", 10, { type: "text" });
  const world = frame_world((page) => page.add(field));
  world.page.active = field;
  world.key("frame.exit");
  assert.deepEqual([field.blurred, world.content.window_focuses], [0, 0], "a field the user focused in the page stays");
  world.page.active = null;
  world.key("frame.exit");
  assert.equal(world.content.window_focuses, 0);
});

test("]] and [[ click the PDF viewer's own buttons, a count that many times, and stop where the viewer disables them", () => {
  const button = (pages_left: number) => {
    const made = { clicks: 0, get disabled() { return made.clicks >= pages_left; }, click: () => void made.clicks++ };
    return made;
  };
  const viewer = (patch: Record<string, unknown> = {}) => {
    const world = frame_world(() => {});
    const [next, previous] = [button(5), button(0)];
    const selected: string[] = [];
    Object.assign(world.document, {
      contentType: "application/pdf",
      nodePrincipal: { spec: "resource://pdf.js/web/viewer.html" },
      querySelector: (selector: string) => (selected.push(selector), { "#toolbarContainer button#next": next, "#toolbarContainer button#previous": previous }[selector] ?? null),
      ...patch,
    });
    return { world, next, previous, selected };
  };
  const { world, next, previous, selected } = viewer();
  world.key("page.follow", { direction: "next", steps: 3 });
  assert.equal(next.clicks, 3);
  world.key("page.follow", { direction: "next", steps: 2_000_000 });
  assert.equal(next.clicks, 5, "the viewer's end");
  world.key("page.follow", { direction: "prev", steps: 1 });
  assert.equal(previous.clicks, 0, "a disabled button is not clicked");
  selected.length = 0;
  world.key("page.follow", { direction: "constructor", steps: 1 });
  world.key("page.follow", { direction: "button#next", steps: 1 });
  assert.deepEqual(selected, [], "a direction off the list reads nothing from the page");
  const endless = viewer({ querySelector: () => endless_button });
  const endless_button = button(Number.POSITIVE_INFINITY);
  endless.world.key("page.follow", { direction: "next", steps: 2_000_000 });
  assert.equal(endless_button.clicks, 1000, "the count is capped");
  for (const [what, patch] of [
    ["a web page that says it is a PDF", { nodePrincipal: { spec: "https://example.org/resource://pdf.js/" } }],
    ["the viewer's principal on another type", { contentType: "text/html" }],
    ["a principal with no address", { nodePrincipal: {} }],
  ] as const) {
    const other = viewer(patch);
    other.world.key("page.follow", { direction: "next", steps: 1 });
    assert.deepEqual([other.next.clicks, other.selected], [0, []], what);
  }
  const bare = viewer({ querySelector: () => null });
  bare.world.key("page.follow", { direction: "next", steps: 1 });
});

test("the frame script does nothing with the pref off, for another document, or for a message it does not own", () => {
  const off = frame_world((page) => page.add(control("input", 10)), { enabled: false });
  off.key("page.focus_input");
  assert.equal(off.page.active, null);
  const field = control("input", 10);
  const world = frame_world((page) => page.add(field));
  world.key("page.focus_input", {}, { inner: 99 });
  world.key("page.heading", { direction: "sideways", steps: 1 });
  world.key("page.focus_field", { direction: "next", steps: -3 });
  world.key("no.such.key", {});
  world.deliver("page-key", "junk");
  assert.equal(world.page.active, field, "a bad steps count is a count of 1 and the rest did nothing");
});

test("the heading list is the page's rows in order, and a pick scrolls to the snapshot's heading, which the page may have dropped", () => {
  const first = heading(1, 0, "Intro");
  const second = heading(2, 800, "Install   steps");
  const world = frame_world((page) => page.add(first, paragraph(100), second, element("h3", 900, {}, "")));
  const [listed] = world.ask("headings");
  assert.deepEqual(listed, { req: 1, inner: 7, rows: [[1, "Intro"], [2, "Install steps"]] });
  const [went] = world.ask("heading_go", { index: 1 });
  assert.deepEqual([went!["ok"], world.page.scrolls.at(-1)?.element], [true, second]);
  assert.deepEqual(world.ask("heading_go", { index: 5 })[0], { req: 3, inner: 7, ok: false, error: "none" });
  world.page.body.children.splice(2, 1);
  second.parent = null;
  assert.deepEqual(world.ask("heading_go", { index: 1 })[0], { req: 4, inner: 7, ok: false, error: "gone" });
  assert.deepEqual(world.ask("headings", {}, 99)[0], { req: 5, inner: 99, error: "changed" }, "a request for another document is answered as changed");
});

test("a pasted text goes into the field that was armed through the editing command, else the field's own range, and never into a non-field", () => {
  const field = control("input", 10, { type: "text" }, { selectionStart: 0, selectionEnd: 0, setRangeText: (text: string) => void (field.value += text) } as Partial<El>);
  const world = frame_world((page) => page.add(field, element("div", 50)));
  world.deliver("paste", { inner: 7, text: "hello" });
  assert.deepEqual(world.executed, [], "nothing was armed");
  field.focus();
  world.deliver("paste-arm", { inner: 7 });
  world.deliver("paste", { inner: 7, text: "hello\u0000\u200b world\nnext" });
  assert.deepEqual(world.executed, ["insertText:hello world\nnext"], "control and format characters are stripped, a newline stays");
  world.deliver("paste", { inner: 7, text: "again" });
  assert.equal(world.executed.length, 1, "one arm serves one paste");
  world.page.exec_result = false;
  world.deliver("paste-arm", { inner: 7 });
  world.deliver("paste", { inner: 7, text: "more" });
  assert.equal(field.value, "more", "without the editing command the field takes the text as a range");
  world.deliver("paste-arm", { inner: 7 });
  world.deliver("paste", { inner: 8, text: "stale" });
  world.deliver("paste-arm", { inner: 7 });
  field.readOnly = true;
  world.deliver("paste", { inner: 7, text: "read only" });
  assert.deepEqual(world.executed.length, 2, "another document and a read-only field get nothing");
  world.page.active = world.page.body.children[1]!;
  world.deliver("paste-arm", { inner: 7 });
  world.deliver("paste", { inner: 7, text: "div" });
  assert.equal(world.executed.length, 2);
});

test("the key that broke a sequence is typed where the focus is, even when the held keys are refused", () => {
  const first = control("input", 10, { type: "text" });
  const second = control("input", 20, { type: "text" });
  const world = frame_world((page) => page.add(first, second));
  first.focus();
  world.deliver("held-arm", { inner: 7 });
  second.focus();
  world.deliver("held-type", { inner: 7, text: "j", then: "a" });
  assert.deepEqual(world.executed, ["insertText:a"], "the held j is refused in the other field, the a is not");
  first.focus();
  world.deliver("held-arm", { inner: 7 });
  world.deliver("held-type", { inner: 7, text: "j", then: "a" });
  assert.deepEqual(world.executed.slice(1), ["insertText:j", "insertText:a"]);
});

test("a paste goes nowhere when the focus moved to another field after the arm", () => {
  const first = control("input", 10, { type: "text" });
  const second = control("input", 20, { type: "password" });
  const world = frame_world((page) => page.add(first, second));
  first.focus();
  world.deliver("paste-arm", { inner: 7 });
  second.focus();
  world.deliver("paste", { inner: 7, text: "secret" });
  assert.deepEqual(world.executed, []);
});

test("held keys of an insert sequence type into the field armed when the first key was held, as the user's own text, and one arm serves one run only for that field", () => {
  const first = control("input", 10, { type: "text" });
  const second = control("input", 20, { type: "text" });
  const world = frame_world((page) => page.add(first, second));
  world.deliver("held-type", { inner: 7, text: "j" });
  assert.deepEqual(world.executed, [], "nothing was armed");
  first.focus();
  world.deliver("held-arm", { inner: 7 });
  world.deliver("held-type", { inner: 7, text: "j\u0000 " });
  assert.deepEqual(world.executed, ["insertText:j "]);
  world.deliver("held-type", { inner: 7, text: "again" });
  assert.equal(world.executed.length, 1, "one arm serves one run");
  world.deliver("held-arm", { inner: 7 });
  world.deliver("held-type", { inner: 8, text: "stale" });
  second.focus();
  world.deliver("held-type", { inner: 7, text: "wrong field" });
  assert.equal(world.executed.length, 1, "another document and another field get nothing");
  world.page.active = world.page.body;
  world.deliver("held-type", { inner: 7, text: "no field" });
  assert.equal(world.executed.length, 1);
});

// The parent's two kinds over a tab the module may act in.
function parent_world({ private_window = false } = {}) {
  const firefox = create_firefox({ extra_files: { [PAGE_KEYS_FILE]: source_of(PAGE_KEYS_FILE) } });
  firefox.start_extension();
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} });
  const window = firefox.make_window({ private_window });
  const a = window.add_tab();
  const b = window.add_tab();
  window.load();
  for (const tab of [a.tab, b.tab]) Object.assign(tab, { closing: false, ownerGlobal: { closed: false } });
  const services = firefox.Services as Record<string, unknown>;
  const wm = services.wm as { getEnumerator(type: string | null): unknown[] };
  services.wm = { getEnumerator: (type: string | null) => (type === "navigator:browser" ? [window.win] : wm.getEnumerator(type)) };
  window.select(a.tab);
  const tracker = (window.win as unknown as { ChromeUtils: { importESModule(url: string): { ExtensionParent: { apiManager: { global: { tabTracker: { getId(tab: unknown): number } } } } } } }).ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs").ExtensionParent.apiManager.global.tabTracker;
  const ids = { a: tracker.getId(a.tab), b: tracker.getId(b.tab) };
  let next_id = 0;
  const flush = async () => {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
  };
  const replies = () => (firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { reply_to: string; ok: boolean; error?: string; value?: string }[];
  // Sends the kind, lets the frame script's answer come from `answer` (given the request the module sent the tab), and returns the module's reply.
  async function call(kind: string, args: Record<string, unknown>, answer?: (request: Record<string, unknown>, tab: typeof a) => void, tab = a) {
    const id = `r${next_id++}`;
    const before = firefox.sent_to_frames.length;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id, kind, args, sent_at: Date.now() }]);
    await flush();
    const asked = firefox.sent_to_frames.slice(before).filter((each) => each.name === `${PREFIX}page-ask`);
    if (answer && asked[0]) answer(asked[0].data as Record<string, unknown>, tab);
    await flush();
    const reply = replies().find((each) => each.reply_to === id);
    return { reply: reply && plain(reply), asked: asked.map((each) => plain(each.data)) };
  }
  const frame_answers = (tab: typeof a, data: Record<string, unknown>) => firefox.emit_message(`${PREFIX}page-reply`, tab.browser, data);
  return { firefox, window, a, b, ids, call, frame_answers };
}

test("page_headings.read asks the tab's frame script and replies with the rows capped and cleaned", async () => {
  const { call, frame_answers, ids } = parent_world();
  const rows = [[1, "  Title\u0000 "], [9, "bad level"], [2, "x".repeat(300)], "junk", [3, 5]];
  const { reply, asked } = await call("page_headings.read", { tab_id: ids.a }, (request, tab) => frame_answers(tab, { req: request["req"], inner: request["inner"], rows }));
  assert.deepEqual(asked.map((each) => ({ name: each.name, inner: each.inner })), [{ name: "headings", inner: 10 }]);
  assert.equal(reply?.ok, true);
  const listed = JSON.parse(reply!.value!) as [number, string][];
  assert.deepEqual(listed.map(([level, text]) => [level, text.length]), [[1, 5], [2, 120]]);
  assert.equal(listed[0]![1], "Title");
});

test("page_headings.read keeps a list of many long headings under its byte cap and its row cap", async () => {
  const { call, frame_answers, ids } = parent_world();
  const rows = Array.from({ length: 900 }, (_, index) => [2, `${index} ${"é".repeat(115)}`]);
  const { reply } = await call("page_headings.read", { tab_id: ids.a }, (request, tab) => frame_answers(tab, { req: request["req"], inner: request["inner"], rows }));
  assert.equal(reply?.ok, true);
  const listed = JSON.parse(reply!.value!) as unknown[];
  assert.ok(listed.length > 100 && listed.length <= 300, `${listed.length} rows`);
  assert.ok(new TextEncoder().encode(reply!.value!).length <= 40_000);
});

test("page_headings.read refuses a tab that is gone, not selected or not the asker's, and a reply from another tab, document or request is not heard", async () => {
  const { call, frame_answers, ids, a, b } = parent_world();
  assert.equal((await call("page_headings.read", { tab_id: 9999 })).reply?.ok, false);
  assert.equal((await call("page_headings.read", { tab_id: ids.b })).reply?.error, "The tab that asked is no longer selected");
  const wrong_tab = await call("page_headings.read", { tab_id: ids.a }, (request) => frame_answers(b, { req: request["req"], inner: request["inner"], rows: [[1, "From another tab"]] }));
  assert.equal(wrong_tab.reply?.ok, undefined, "a reply from another tab is ignored and the call waits");
  const stale = await call("page_headings.read", { tab_id: ids.a }, (request, tab) => frame_answers(tab, { req: request["req"], inner: 99, rows: [[1, "Old page"]] }));
  assert.equal(stale.reply?.ok, undefined, "a reply for another document is ignored");
  const loaded = await call("page_headings.read", { tab_id: ids.a }, (request, tab) => {
    (tab.browser as { innerWindowID: number }).innerWindowID = 11;
    frame_answers(tab, { req: request["req"], inner: request["inner"], rows: [[1, "Before the load"]] });
  });
  assert.equal(loaded.reply?.ok, undefined);
  (a.browser as { innerWindowID: number }).innerWindowID = 10;
});

test("page_heading.go sends the index and turns the frame script's answer into the reply", async () => {
  const { call, frame_answers, ids } = parent_world();
  const went = await call("page_heading.go", { tab_id: ids.a, index: 3 }, (request, tab) => frame_answers(tab, { req: request["req"], inner: request["inner"], ok: true }));
  assert.deepEqual([went.asked[0]?.name, went.asked[0]?.index, went.reply?.ok], ["heading_go", 3, true]);
  const gone = await call("page_heading.go", { tab_id: ids.a, index: 3 }, (request, tab) => frame_answers(tab, { req: request["req"], inner: request["inner"], ok: false, error: "gone" }));
  assert.deepEqual([gone.reply?.ok, gone.reply?.error], [false, "That heading is gone"]);
  const none = await call("page_heading.go", { tab_id: ids.a, index: 3 }, (request, tab) => frame_answers(tab, { req: request["req"], inner: request["inner"], ok: false, error: "none" }));
  assert.equal(none.reply?.error, "No such heading");
  const far = await call("page_heading.go", { tab_id: ids.a, index: 5000 });
  assert.deepEqual([far.asked, far.reply?.error], [[], "No such heading"], "an index past the list cap never reaches the page");
});

// A page whose only scroll box is the scrolling element, with the offset a mark keeps.
function scrolling_world(offset: { x: number; y: number } | null, options: Parameters<typeof frame_world>[1] = {}) {
  const world = frame_world(() => {}, options);
  const scrolled: { left: number; top: number; behavior: string }[] = [];
  const box = {
    scrollLeft: offset?.x ?? 0,
    scrollTop: offset?.y ?? 0,
    scrollHeight: 4000,
    clientHeight: 500,
    scrollWidth: 800,
    clientWidth: 800,
    ownerDocument: world.document,
    scrollTo: (to: { left: number; top: number; behavior: string }) => void scrolled.push(to),
  };
  (world.document as unknown as { scrollingElement: unknown }).scrollingElement = offset === null ? null : box;
  return { ...world, scrolled, box };
}

test("position answers the scroll box's offset in whole pixels, and nothing when the page has no box", () => {
  const { ask, box } = scrolling_world({ x: 12.4, y: 340.6 });
  assert.deepEqual(ask("position", {}), [{ req: 1, inner: 7, x: 12, y: 341 }]);
  box.scrollTop = Number.NaN;
  assert.deepEqual(ask("position", {}), [{ req: 2, inner: 7, error: "none" }]);
  box.scrollTop = 1e9;
  assert.deepEqual(ask("position", {}), [{ req: 3, inner: 7, error: "none" }]);
  assert.deepEqual(scrolling_world(null).ask("position", {}), [{ req: 1, inner: 7, error: "none" }]);
});

test("scroll_to scrolls the box instantly to a whole offset, and refuses anything else", () => {
  const { ask, scrolled } = scrolling_world({ x: 0, y: 0 });
  assert.deepEqual(ask("scroll_to", { x: 3, y: 777 }), [{ req: 1, inner: 7, ok: true }]);
  assert.deepEqual(plain(scrolled), [{ left: 3, top: 777, behavior: "instant" }]);
  for (const bad of [{ x: 1.5, y: 0 }, { x: 0, y: 1e9 }, { x: "0", y: 0 }, { x: 0 }, {}]) assert.equal(ask("scroll_to", bad)[0]!["error"], "none", JSON.stringify(bad));
  assert.equal(scrolled.length, 1);
});

test("position and scroll_to answer 'changed' for another document or with the module off", () => {
  const other = scrolling_world({ x: 0, y: 0 });
  assert.equal(other.ask("position", {}, 99)[0]!["error"], "changed");
  assert.equal(other.ask("scroll_to", { x: 1, y: 1 }, 99)[0]!["error"], "changed");
  const off = scrolling_world({ x: 0, y: 0 }, { enabled: false });
  assert.equal(off.ask("position", {})[0]!["error"], "changed");
  assert.deepEqual(off.scrolled, []);
});

test("the box finder is the scroll feature's, line for line, but for its key-repeat cache", () => {
  const own = source_of(PAGE_KEYS_FILE);
  const scroll = source_of(FEATURE_FILE);
  const finder = (source: string) => /const can_scroll = [\s\S]*?\n    \};\n/.exec(source)![0];
  assert.equal(finder(own), finder(scroll), "can_scroll");
  const body = (source: string) => /function scroll_box\(axis\) \{\n([\s\S]*?)\n    \}\n/.exec(source)![1]!.split("\n");
  const cache = (line: string) => /\bkept\b|\bnow\b|\bkeep\b/.test(line);
  const without_cache = body(scroll).filter((line) => !cache(line));
  assert.deepEqual(body(own), without_cache);
});
