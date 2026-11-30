// The chrome hints feature (browser_module/desertfox-chrome-hints.js) where no content script hears a key: a tab's prompt, a settings sub-dialog, the Library and Page Info.
// It drives the start from the user's own binding (the token's single use, expiry and window), what each place labels, and every end that must take the hold back.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as protocol from "../../src/shared/browser_module_protocol.ts";
import { IME_ENABLED, key_event } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";
import { Node } from "./chrome_dom.ts";
import { box, browser_with_dialog, button, chrome_window, library, page_info, settle, started, STATE } from "./chrome_windows.ts";

test("the binding typed in the Library holds the keys from its first key, asks the extension once with a token, and the controls there get labels", async () => {
  const run = started(library);
  const first = run.chrome.press("g");
  assert.ok(first.prevented, "the binding's first key went on to the tree");
  assert.equal(run.held(), "chrome_hints.prefix");
  assert.ok(run.chrome.press("B").prevented);
  assert.equal(run.held(), "chrome_hints");
  assert.equal(run.tokens().length, 1);
  assert.ok(protocol.validate_message_list(run.from_module(), protocol.MODULE_TO_EXTENSION_KINDS, Date.now()).ok);
  assert.deepEqual(await run.collect_here(5), { v: 1, reply_to: "r0", ok: true });
  const rows = run.target_rows();
  assert.deepEqual(rows.map((row) => row.slice(1)), [[10, 10, 60, 24], [80, 10, 60, 24], [400, 120, 60, 24]], "the search field got a label, or a button lost its");
  assert.equal(run.chrome.layers().length, 1);
  await run.draw(5, [[rows[0]![0]!, "a"], [rows[1]![0]!, "s"]]);
  assert.deepEqual(run.chrome.labels(), [{ text: "a", left: "10px", top: "10px" }, { text: "s", left: "80px", top: "10px" }]);
  assert.equal((await run.pick(5, rows[1]![0]!))?.ok, true);
  assert.equal((run.chrome as unknown as { organize: Node }).organize.open, true, "a menu pick did not open the menu");
  assert.equal(run.held(), undefined, "a pick left the keys held");
});

test("a start token works once: a second collect_here with it is refused and starts nothing", async () => {
  const run = started(library);
  run.type_binding();
  const token = run.tokens()[0]!;
  assert.equal((await run.collect_here(5, token))?.ok, true);
  assert.equal((await run.collect_here(6, token))?.error, "The hint key is stale");
  assert.equal(run.pushes("chrome_hints.end").length, 0, "the refused reuse ended the live session");
  assert.equal(run.chrome.layers().length, 1);
  assert.equal((await run.collect_here(7, token + 1))?.error, "The hint key is stale", "a token the module never made opened a session");
});

test("a start token expires: its timer releases the hold, and a late collect_here is refused", async () => {
  const run = started(library);
  run.type_binding();
  run.chrome.fire_timers();
  assert.equal(run.held(), undefined, "an unanswered start kept the window's keys");
  assert.ok(!run.chrome.press("j").prevented, "a key after the start expired was taken");
  assert.equal((await run.collect_here(5))?.error, "The hint key is stale");
  assert.equal(run.chrome.layers().length, 0);
});

test("a token is bound to its window: with another window in front it opens nothing there, and it is spent", async () => {
  const run = started(library);
  run.type_binding();
  const token = run.tokens()[0]!;
  const other = page_info(run.firefox);
  (run.firefox.Services.focus as { activeWindow: unknown }).activeWindow = other.win;
  assert.equal((await run.collect_here(5, token))?.error, "The window is not in front");
  assert.equal(other.layers().length + run.chrome.layers().length, 0);
  assert.equal(run.held(other.win), undefined);
  assert.equal(run.held(), undefined, "a refused start kept the keys of its window");
  (run.firefox.Services.focus as { activeWindow: unknown }).activeWindow = run.chrome.win;
  assert.equal((await run.collect_here(6, token))?.error, "The hint key is stale", "a token refused once opened a session later");
});

test("a binding typed in a field, in a page, with no binding listed or past the toolbar switch is left alone", async () => {
  const field = started(library);
  field.chrome.focus((field.chrome as unknown as { search: Node }).search);
  assert.ok(!field.type_binding().some((event) => event.prevented), "a key typed in the search field was taken");
  assert.deepEqual(field.tokens(), []);

  const remote = started(library);
  remote.chrome.win.windowUtils.IMEStatus = IME_ENABLED;
  assert.ok(!remote.type_binding().some((event) => event.prevented));

  const page = started((firefox) => {
    const window = chrome_window(firefox, "navigator:browser", (root) => root.append(button("reload-button", 10)));
    window.focus(new Node("browser", { isRemoteBrowser: true } as never));
    return window;
  });
  assert.ok(!page.type_binding().some((event) => event.prevented), "a key for the page's content script was taken");

  const unbound = started(library, { state: { ...STATE, chrome_hint_keys: undefined } });
  assert.ok(!unbound.type_binding().some((event) => event.prevented));

  const off = started(library, { state: { ...STATE, enabled: false } });
  assert.ok(!off.type_binding().some((event) => event.prevented));
  assert.deepEqual([...field.tokens(), ...remote.tokens(), ...page.tokens(), ...unbound.tokens(), ...off.tokens()], []);
});

test("a key off the binding drops the held first key and is tried alone, and Escape drops it without reaching the window", () => {
  const run = started(library);
  run.chrome.press("g");
  assert.ok(!run.chrome.press("x").prevented, "a key off the binding was taken");
  assert.equal(run.held(), undefined);
  run.chrome.press("g");
  assert.ok(run.chrome.press("Escape").prevented);
  assert.equal(run.held(), undefined);
  run.chrome.press("g");
  run.chrome.win.fire("deactivate");
  assert.equal(run.held(), undefined, "half a binding kept the keys after the window left the front");
  assert.deepEqual(run.tokens(), []);
});

test("Escape, a click, the window leaving the front and the pref off each end a start and release the hold", async () => {
  for (const end of ["Escape", "mousedown", "deactivate", "pref"]) {
    const run = started(library);
    run.type_binding();
    if (end === "Escape") assert.ok(run.chrome.press("Escape").prevented);
    else if (end === "pref") run.firefox.set_pref(false);
    else run.chrome.win.fire(end);
    assert.equal(run.held(), undefined, end);
    assert.notEqual((await run.collect_here(5))?.ok, true, end);
  }
});

test("keys typed while the extension answers wait for the labels, and the popup walk leaves them alone", async () => {
  const run = started(library, { walk: true });
  run.chrome.press("j");
  run.chrome.fire_timers();
  assert.deepEqual(run.typed, ["ArrowDown"], "the walk is not attached to the Library, so the test proves nothing");
  run.type_binding();
  // No timer runs here: the start's own timer would expire it. A walk key would wait in a timer too, which the end of the test runs.
  const early = run.chrome.press("j");
  assert.ok(early.prevented);
  assert.equal((await run.collect_here(5))?.error, undefined);
  assert.deepEqual(run.pushes("chrome_hints.key"), []);
  const rows = run.target_rows();
  await run.draw(5, [[rows[0]![0]!, "j"], [rows[1]![0]!, "k"]]);
  run.chrome.press("k");
  run.chrome.fire_timers();
  assert.deepEqual(run.pushes("chrome_hints.key").map((args) => args.key), ["j", "k"]);
  assert.deepEqual(run.typed, ["ArrowDown"], "the walk moved the tree on a key meant for the labels");
});

test("in a window opened after startup, where the walk hears keys first, the walk holds a binding's first j and starts chrome hints with it, and a j outside their places still walks", async () => {
  const run = started(library, { walk: true, state: { ...STATE, chrome_hint_keys: [["j", "B"]] } });
  const with_typing = <T extends { win: object }>(window: T) => (Object.assign(window.win, { KeyboardEvent: class { key: string; constructor(_type: string, init: { key: string }) { this.key = init.key; } } }), window);
  const other = with_typing(library(run.firefox));
  run.open_window(other);
  (run.firefox.Services.focus as { activeWindow: unknown }).activeWindow = other.win;
  const first = other.press("j");
  assert.equal(run.held(other.win), undefined, "chrome hints took the binding's first key from the walk, which owns it");
  assert.ok(first.prevented);
  other.press("B");
  assert.equal(run.tokens().length, 1, "the binding did not start");
  assert.equal(run.held(other.win), "chrome_hints");
  other.fire_timers();
  assert.deepEqual(run.typed, [], "the walk typed an arrow key for a key of the binding");

  const picture = with_typing(chrome_window(run.firefox, "Toolkit:PictureInPicture", (root) => root.append(button("close", 10))));
  run.open_window(picture);
  assert.ok(picture.press("j").prevented, "a j that chrome hints leave alone did not walk");
  picture.fire_timers();
  assert.deepEqual(run.typed, ["ArrowDown"]);
});

test("in a window opened after startup, the walk holds a binding's first j in an open app menu, with the focus on a shadow control or on nothing", () => {
  for (const focus_on of ["shadow control", "nothing"]) {
    const run = started(library, { walk: true, state: { ...STATE, chrome_hint_keys: [["j", "B"]] } });
    const panel = new Node("panel", { id: "appMenu-popup", state: "open", box: box(700, 40, 300, 400) });
    const view = new Node("panelview", { id: "appMenu-mainView", box: box(700, 40, 300, 400) });
    view.setAttribute("visible", "true");
    // A moz-toggle keeps its focusable button in its shadow root, and the core follows the focus in there.
    const toggle = new Node("moz-toggle", { box: box(720, 60, 200, 24) });
    const shadow = new Node("#shadow");
    const inner = new Node("button", { box: box(720, 60, 200, 24) });
    shadow.append(inner);
    Object.assign(toggle, { openOrClosedShadowRoot: shadow });
    shadow.host = toggle;
    const multiview = new Node("panelmultiview");
    view.append(toggle);
    multiview.append(view);
    panel.append(multiview);
    const other = chrome_window(run.firefox, "navigator:browser", (root) => root.append(panel));
    other.own();
    Object.assign(other.win, { KeyboardEvent: class { key: string; constructor(_type: string, init: { key: string }) { this.key = init.key; } } });
    other.focus(focus_on === "nothing" ? other.root : inner);
    run.open_window(other);
    (run.firefox.Services.focus as { activeWindow: unknown }).activeWindow = other.win;
    assert.ok(other.press("j").prevented, focus_on);
    assert.equal(run.held(other.win), undefined, `${focus_on}: chrome hints took the binding's first key from the walk, which owns it`);
    assert.ok(other.press("B").prevented, `${focus_on}: the binding's second key was left to the panel`);
    assert.equal(run.tokens().length, 1, `${focus_on}: the binding did not start chrome hints`);
    other.fire_timers();
    assert.deepEqual(run.typed, [], `${focus_on}: the walk typed an arrow key for a key of the binding`);
  }
});

test("in a window opened after startup, a key off a binding's held first j walks and drops the held key", () => {
  const run = started(library, { walk: true, state: { ...STATE, chrome_hint_keys: [["j", "B"]] } });
  const other = library(run.firefox);
  Object.assign(other.win, { KeyboardEvent: class { key: string; constructor(_type: string, init: { key: string }) { this.key = init.key; } } });
  run.open_window(other);
  (run.firefox.Services.focus as { activeWindow: unknown }).activeWindow = other.win;
  assert.ok(other.press("j").prevented, "the walk did not hold the binding's first key");
  assert.equal(run.held(other.win), undefined);
  assert.ok(other.press("k").prevented, "k reached the tree as a letter");
  assert.equal(run.held(other.win), undefined);
  other.fire_timers();
  assert.deepEqual(run.typed, ["ArrowUp"]);
});

test("the lent start_place refuses an untrusted event, keys off the bindings, a field or page focus and a holder of the keys", () => {
  type Lent = { start_place(args: { window: unknown; event: unknown; keys: string }): boolean };
  const lent = (run: ReturnType<typeof started>) => (run.firefox.Services.desertfox_browser_module as { page_hints(): Lent }).page_hints();
  const ask = (run: ReturnType<typeof started>, patch: { isTrusted?: boolean } = {}, keys = "g B") => lent(run).start_place({ window: run.chrome.win, event: key_event("B", patch), keys });

  const accepted = started(library);
  assert.equal(ask(accepted), true, "a trusted listed binding in the Library did not start");
  assert.equal(accepted.tokens().length, 1);

  const untrusted = started(library);
  assert.equal(ask(untrusted, { isTrusted: false }), false);
  const unlisted = started(library);
  assert.equal(ask(unlisted, {}, "g x"), false);
  const field = started(library);
  field.chrome.focus((field.chrome as unknown as { search: Node }).search);
  assert.equal(ask(field), false);
  const page = started((firefox) => {
    const window = chrome_window(firefox, "navigator:browser", (root) => root.append(button("reload-button", 10)));
    window.focus(new Node("browser", { isRemoteBrowser: true } as never));
    return window;
  });
  assert.equal(ask(page), false);
  const held = started(library);
  (held.firefox.Services.desertfox_browser_module as { hold_keys(win: unknown, owner: string): boolean }).hold_keys(held.chrome.win, "another_feature");
  assert.equal(ask(held), false);
  assert.deepEqual([...untrusted.tokens(), ...unlisted.tokens(), ...field.tokens(), ...page.tokens(), ...held.tokens()], [], "a refused start asked the extension");
});

test("the first claim of the hint places stays, a second one is logged, and a null claim gives the slot back", () => {
  const run = started(library);
  const lent = (run.firefox.Services.desertfox_browser_module as { page_hints(): { claim_places(claim: unknown): void } }).page_hints();
  lent.claim_places(() => true);
  lent.claim_places(() => true);
  assert.equal(run.firefox.errors.filter((line: string) => line.includes("claim the hint places")).length, 1);
  lent.claim_places(null);
  lent.claim_places(() => false);
  assert.equal(run.firefox.errors.filter((line: string) => line.includes("claim the hint places")).length, 1, "a claim after the slot was given back was logged");
});

test("a start whose hold the core refuses asks the extension nothing and holds nothing", () => {
  const run = started(library);
  const core = run.firefox.Services.desertfox_browser_module as { hold_keys(win: unknown, owner: string): boolean };
  const hold_keys = core.hold_keys;
  core.hold_keys = (win, owner) => owner !== "chrome_hints" && hold_keys(win, owner);
  run.type_binding();
  assert.deepEqual(run.tokens(), [], "the start asked the extension without the window's keys held");
  assert.equal(run.held(), undefined);
  assert.equal(run.chrome.press("x").prevented, false, "a refused start took a key");
});

test("in a tab's prompt the buttons in the dialog's shadow root get labels at their place in the window, the prompt's field gets none, and a pick clicks", async () => {
  const run = started(browser_with_dialog);
  run.type_binding();
  assert.equal((await run.collect_here(5))?.ok, true);
  const rows = run.target_rows();
  assert.deepEqual(rows.map((row) => row.slice(1)), [[500, 350, 60, 24], [600, 350, 60, 24]]);
  await run.draw(5, [[rows[0]![0]!, "a"], [rows[1]![0]!, "s"]]);
  assert.deepEqual(run.chrome.labels().map((label) => [label.left, label.top]), [["500px", "350px"], ["600px", "350px"]]);
  // A prompt's pick must name the label the user's keys spelled, typed after the labels showed a while.
  run.chrome.clock.now += 300;
  run.chrome.press("s");
  assert.equal((await run.pick(5, rows[1]![0]!))?.ok, true);
  const chrome = run.chrome as unknown as { cancel: Node; accept: Node; field: Node };
  assert.deepEqual([chrome.cancel.clicks, chrome.accept.clicks], [1, 0]);
});

test("a binding typed in the prompt's field starts nothing, so it types there", () => {
  const run = started(browser_with_dialog);
  run.chrome.focus((run.chrome as unknown as { field: Node }).field);
  assert.ok(!run.type_binding().some((event) => event.prevented));
  assert.deepEqual(run.tokens(), []);
});

// The print dialog's settings: a select focused as Firefox opens it, the system principal unless `system` is false, and `state` beside the gB binding.
function print_dialog({ system = true, state = {} as Record<string, unknown> } = {}) {
  const picker = new Node("select", { id: "printer-picker", box: box(20, 100, 200) });
  const run = started((firefox) => browser_with_dialog(firefox, { url: PRINT_URL, extra: [picker] }), { state: { ...STATE, ...state } });
  const chrome = run.chrome as unknown as { dialog_doc: { document: object }; field: Node };
  if (system) Object.assign(chrome.dialog_doc.document, { nodePrincipal: { isSystemPrincipal: true } });
  run.chrome.focus(picker);
  type Starts = { start_print(args: object): boolean; start_print_page(args: object): boolean };
  const lent = () => (run.firefox.Services.desertfox_browser_module as { page_hints(): Starts }).page_hints();
  const trusted = key_event("B");
  return { ...run, picker, field: chrome.field, lent, trusted };
}
const PRINT_URL = "chrome://global/content/print.html";

// The same dialog with its preview beside the settings frame and the focus on the preview. `broken` takes one part of the structure away, and `unloaded` leaves the preview with no shown version yet.
type Broken = "remote" | "stack" | "print-preview" | "settings" | "system" | "detached";
function print_preview_dialog({ broken = undefined as Broken | undefined, unloaded = false, state = {} as Record<string, unknown> } = {}) {
  const print = print_dialog({ system: broken !== "system", state });
  const chrome = print.chrome as unknown as { frame: Node; dialog_view: Node; dialog_doc: { document: { documentURI: string } }; cancel: Node };
  Object.assign(chrome.frame, { contentDocument: chrome.dialog_doc.document });
  if (broken === "settings") chrome.dialog_doc.document.documentURI = "about:blank";
  if (broken === "detached") Object.assign(chrome.dialog_view, { browsingContext: { embedderElement: null } });
  const preview_element = new Node(broken === "print-preview" ? "vbox" : "print-preview", { box: box(10, 200, 280, 400) });
  const stack = new Node("stack", { className: broken === "stack" ? "" : "previewStack", box: box(10, 200, 280, 400) });
  const preview = Object.assign(new Node("browser", { className: "printPreviewBrowser", box: box(10, 200, 280, 400) }), { isRemoteBrowser: broken !== "remote" });
  if (unloaded) preview.visible = false;
  else {
    stack.setAttribute("previewtype", "source");
    preview.setAttribute("previewtype", "source");
  }
  stack.append(preview);
  preview_element.append(stack);
  preview_element.query[":scope > stack.previewStack"] = [stack];
  print.chrome.root.append(preview_element);
  print.chrome.own();
  const focusable = [preview, print.picker, chrome.cancel];
  for (const node of focusable) Object.assign(node, { focus: () => print.chrome.focus(node) });
  print.chrome.focus(preview);
  const focused = () => (print.chrome.win as unknown as { document: { commandDispatcher: { focusedElement: Node | undefined } } }).document.commandDispatcher.focusedElement;
  const start = (patch: Partial<FakeEvent> = {}, keys = "g B") => print.lent().start_print({ window: print.chrome.win, event: { ...print.trusted, ...patch }, keys });
  // The boxes of the targets in the window. The toolbar button of the window behind the dialog is the one 10 px from the top.
  const PICKER = [320, 300, 200, 24];
  const CANCEL = [600, 350, 60, 24];
  const PREVIEW = [10, 200, 280, 400];
  const boxes = () => print.target_rows().map((row) => row.slice(1));
  const id_at = (at: number[]) => print.target_rows().find((row) => JSON.stringify(row.slice(1)) === JSON.stringify(at))![0]!;
  // One label on the target, typed as the user does once the labels showed a while.
  const pick_at = async (at: number[]) => {
    const id = id_at(at);
    await print.draw(5, [[id, "a"]]);
    print.chrome.clock.now += 300;
    print.chrome.press("a");
    return print.pick(5, id);
  };
  return { ...print, preview, dialog_view: chrome.dialog_view, dialog_document: chrome.dialog_doc.document, cancel: chrome.cancel, focused, start, boxes, pick_at, PICKER, CANCEL, PREVIEW };
}

test("from the print preview the lent start labels the settings and the preview, not the window behind, and picking a settings label focuses it", async () => {
  const env = print_preview_dialog();
  assert.equal(env.start(), true);
  assert.equal(env.held(), "chrome_hints");
  assert.equal((await env.collect_here(5))?.ok, true);
  for (const at of [env.PICKER, env.CANCEL, env.PREVIEW]) assert.ok(env.boxes().some((one) => JSON.stringify(one) === JSON.stringify(at)), `no label at ${at}`);
  assert.ok(!env.boxes().some(([, top]) => top === 10), "the window behind the dialog got a label");
  assert.equal((await env.pick_at(env.PICKER))?.ok, true);
  assert.equal(env.focused(), env.picker);
  assert.equal(env.held(), undefined);
});

test("from the print preview a pick of a settings button focuses and clicks it, and a pick of the preview focuses the preview", async () => {
  const button_pick = print_preview_dialog();
  button_pick.start();
  await button_pick.collect_here(5);
  assert.equal((await button_pick.pick_at(button_pick.CANCEL))?.ok, true);
  assert.equal(button_pick.focused(), button_pick.preview, "a button that waits for Enter took the focus before it");
  assert.equal(button_pick.cancel.clicks, 0);
  button_pick.chrome.clock.now += 5000;
  button_pick.chrome.press("Enter", { timeStamp: button_pick.chrome.clock.now, originalTarget: undefined as never });
  assert.equal(button_pick.focused(), button_pick.cancel);
  assert.equal(button_pick.cancel.clicks, 1);

  const back = print_preview_dialog();
  back.start();
  await back.collect_here(5);
  back.chrome.focus(back.picker);
  assert.equal((await back.pick_at(back.PREVIEW))?.ok, true);
  assert.equal(back.focused(), back.preview);

  const from_settings = print_preview_dialog();
  from_settings.chrome.focus(from_settings.picker);
  from_settings.start();
  await from_settings.collect_here(5);
  await from_settings.pick_at(from_settings.CANCEL);
  from_settings.chrome.clock.now += 5000;
  from_settings.chrome.press("Enter", { timeStamp: from_settings.chrome.clock.now, originalTarget: undefined as never });
  assert.equal(from_settings.focused(), from_settings.picker, "a click from the settings moved the focus");
  assert.equal(from_settings.cancel.clicks, 1);
});

test("Escape ends the labels of the print preview and leaves the focus on the preview", async () => {
  const env = print_preview_dialog();
  env.start();
  await env.collect_here(5);
  assert.equal(env.chrome.layers().length, 1);
  assert.ok(env.chrome.press("Escape").prevented);
  assert.equal(env.chrome.layers().length, 0);
  assert.equal(env.held(), undefined);
  assert.equal(env.focused(), env.preview);
});

test("from the print preview the start refuses an untrusted event, keys no binding lists, a field in the clone, a broken structure, a held window and a module that may not act", () => {
  const ime = print_preview_dialog();
  ime.chrome.win.windowUtils.IMEStatus = IME_ENABLED;
  const held = print_preview_dialog();
  (held.firefox.Services.desertfox_browser_module as { hold_keys(win: unknown, owner: string): boolean }).hold_keys(held.chrome.win, "another_feature");
  const off = print_preview_dialog();
  off.firefox.set_pref(false);
  const refusing: [string, ReturnType<typeof print_preview_dialog>, Partial<FakeEvent>, string][] = [
    ["untrusted", print_preview_dialog(), { isTrusted: false }, "g B"],
    ["unlisted", print_preview_dialog(), {}, "g x"],
    ["a field in the clone", ime, {}, "g B"],
    ["another holder", held, {}, "g B"],
    ["off", off, {}, "g B"],
    ...(["remote", "stack", "print-preview", "settings", "system", "detached"] as const).map((broken): [string, ReturnType<typeof print_preview_dialog>, Partial<FakeEvent>, string] => [broken, print_preview_dialog({ broken }), {}, "g B"]),
  ];
  for (const [what, env, patch, keys] of refusing) {
    assert.equal(env.start(patch, keys), false, what);
    assert.deepEqual(env.tokens(), [], what);
  }
  assert.equal(print_preview_dialog().start(), true, "the whole structure does not start, so the refusals prove nothing");
});

test("a preview that has not loaded gets no label, and the settings still get theirs", async () => {
  const env = print_preview_dialog({ unloaded: true });
  assert.equal(env.start(), true);
  assert.equal((await env.collect_here(5))?.ok, true);
  assert.ok(env.boxes().length > 0);
  assert.ok(!env.boxes().some((at) => JSON.stringify(at) === JSON.stringify(env.PREVIEW)));
  assert.ok(!env.boxes().some(([, top]) => top === 10), "the window behind the dialog got a label");
});

test("a page hint key in the print preview asks for the action, and a plain follow labels and picks as gB does there", async () => {
  const state = { page_hints: true, tree: { children: {}, hint_keys: ["f", "F"] } };
  const page_start = (env: ReturnType<typeof print_preview_dialog>, keys = "f", event: unknown = env.trusted) => env.lent().start_print_page({ window: env.chrome.win, event, keys, count: 0 });
  const collect = async (env: ReturnType<typeof print_preview_dialog>, action: string) => {
    const id = env.send("page_hints.collect", { session: 5, start: env.pushes("page_hints.want").at(-1)!.start, action, colors: "" });
    await settle();
    return env.reply(id);
  };
  const follow = print_preview_dialog({ state });
  assert.equal(page_start(follow), true);
  assert.equal((await collect(follow, "follow"))?.ok, true);
  for (const at of [follow.PICKER, follow.CANCEL, follow.PREVIEW]) assert.ok(follow.boxes().some((one) => JSON.stringify(one) === JSON.stringify(at)), `no label at ${at}`);
  assert.ok(!follow.boxes().some(([, top]) => top === 10), "the window behind the dialog got a label");
  assert.equal((await follow.pick_at(follow.PICKER))?.ok, true);
  assert.equal(follow.focused(), follow.picker);

  const waiting = print_preview_dialog({ state });
  page_start(waiting);
  await collect(waiting, "follow");
  await waiting.pick_at(waiting.CANCEL);
  assert.equal(waiting.cancel.clicks, 0, "a button that waits for Enter was clicked at once");

  const other_action = print_preview_dialog({ state });
  assert.equal(page_start(other_action, "F"), true);
  assert.equal((await collect(other_action, "tab"))?.ok, false);
  assert.equal(other_action.chrome.layers().length, 0);
  assert.equal(other_action.held(), undefined);

  for (const end of ["unload", "TabSelect"]) {
    const ended = print_preview_dialog({ state });
    page_start(ended);
    if (end === "unload") ended.dialog_view.fire(end);
    else ended.chrome.win.fire(end);
    assert.equal(ended.held(), undefined, end);
    assert.equal((await collect(ended, "follow"))?.error, "The hint key is stale", end);
  }

  const left = print_preview_dialog({ state });
  page_start(left);
  left.chrome.focus(Object.assign(new Node("browser"), { isRemoteBrowser: true, ownerDocument: left.preview.ownerDocument }));
  assert.equal((await collect(left, "follow"))?.error, "The print dialog changed");

  const untrusted = print_preview_dialog({ state });
  assert.equal(page_start(untrusted, "f", { ...untrusted.trusted, isTrusted: false }), false);
  assert.equal(page_start(untrusted, "z"), false);
  const broken = print_preview_dialog({ state, broken: "stack" });
  assert.equal(page_start(broken), false);
  assert.deepEqual([...untrusted.pushes("page_hints.want"), ...broken.pushes("page_hints.want")], []);
});

test("the dialog's close, a tab switch, a click and the window leaving the front each end a start from the preview and a session of it", async () => {
  const ends: [string, (env: ReturnType<typeof print_preview_dialog>) => void][] = [
    ["close", (env) => void env.dialog_view.fire("unload")],
    ["a tab switch", (env) => void env.chrome.win.fire("TabSelect")],
    ["a click on the preview", (env) => void env.chrome.win.fire("mousedown")],
    ["a click in the settings", (env) => void env.dialog_view.fire("mousedown")],
    ["deactivate", (env) => void env.chrome.win.fire("deactivate")],
  ];
  for (const [what, end] of ends) {
    const asked = print_preview_dialog();
    asked.start();
    end(asked);
    assert.equal(asked.held(), undefined, `${what} kept the keys of a start`);
    assert.equal((await asked.collect_here(5))?.error, "The hint key is stale", what);
    const shown = print_preview_dialog();
    shown.start();
    await shown.collect_here(5);
    await shown.draw(5, [[shown.target_rows()[0]![0]!, "a"]]);
    end(shown);
    assert.equal(shown.held(), undefined, `${what} kept the keys of a session`);
    assert.equal(shown.chrome.layers().length, 0, what);
    assert.equal((await shown.pick(5, shown.target_rows()[0]![0]!))?.error, "The hints have ended", what);
  }
});

test("a start from the preview labels nothing once another place or another print dialog has the focus, or another window is in front", async () => {
  const other_dialog = print_preview_dialog();
  other_dialog.start();
  const second = print_preview_dialog();
  // Another dialog's settings document in the same window, as a dialog of another tab has.
  const second_frame = Object.assign(new Node("browser", { box: box(300, 200, 400, 200) }), { classList: { contains: (name: string) => name === "dialogFrame" } });
  const second_view = { browsingContext: { embedderElement: second_frame } };
  Object.assign(second.dialog_document, { defaultView: second_view });
  second_frame.ownerDocument = other_dialog.preview.ownerDocument;
  other_dialog.chrome.focus(second.picker);
  assert.equal((await other_dialog.collect_here(5))?.error, "The print dialog changed");

  const closed = print_preview_dialog();
  closed.start();
  closed.chrome.focus(Object.assign(new Node("browser"), { isRemoteBrowser: true, ownerDocument: closed.preview.ownerDocument }));
  assert.equal((await closed.collect_here(5))?.error, "Nothing to hint here");

  const behind = print_preview_dialog();
  behind.start();
  const other_window = page_info(behind.firefox);
  (behind.firefox.Services.focus as { activeWindow: unknown }).activeWindow = other_window.win;
  assert.equal((await behind.collect_here(5))?.error, "The window is not in front");
  for (const env of [other_dialog, closed, behind]) {
    assert.equal(env.chrome.layers().length, 0);
    assert.equal(env.held(), undefined);
  }
  assert.equal(other_window.layers().length, 0);
});

test("a preview of one window starts nothing for another window", () => {
  const env = print_preview_dialog();
  const other = page_info(env.firefox);
  assert.equal(env.lent().start_print({ window: other.win, event: env.trusted, keys: "g B" }), false);
  const browser_window = chrome_window(env.firefox, "navigator:browser", (root) => root.append(button("reload-button", 10)));
  browser_window.focus(env.preview);
  assert.equal(env.lent().start_print({ window: browser_window.win, event: env.trusted, keys: "g B" }), false);
  assert.deepEqual(env.tokens(), []);
});

test("in a private window the preview starts only when the extension may run in private windows", () => {
  for (const allowed of [false, true]) {
    const env = print_preview_dialog();
    Object.assign(env.chrome.win, { private_window: true });
    (env.firefox.extension as { privateBrowsingAllowed: boolean }).privateBrowsingAllowed = allowed;
    assert.equal(env.start(), allowed);
    assert.equal(env.tokens().length, allowed ? 1 : 0);
  }
});

test("with labels up from the preview the binding's keys are the session's, and no second start runs", async () => {
  const env = print_preview_dialog();
  env.start();
  await env.collect_here(5);
  await env.draw(5, [[env.target_rows()[0]![0]!, "a"]]);
  env.type_binding();
  assert.equal(env.tokens().length, 1);
  assert.equal(env.chrome.layers().length, 1);
});

test("in the print dialog the gB binding is the print dialog feature's: the free key leaves it, and the lent start labels with a select focused but not from a text field", () => {
  const print = print_dialog();
  assert.ok(!print.type_binding().some((event) => event.prevented), "chrome hints took a key of the print dialog's walk");
  assert.equal(print.held(), undefined);
  assert.equal(print.lent().start_print({ window: print.chrome.win, event: print.trusted, keys: "g B" }), true);
  assert.equal(print.tokens().length, 1);
  assert.equal(print.held(), "chrome_hints");
  const text = print_dialog();
  text.chrome.focus(text.field);
  assert.equal(text.lent().start_print({ window: text.chrome.win, event: text.trusted, keys: "g B" }), false, "a start ran from a text field of the print dialog");
  assert.equal(text.lent().start_print({ window: text.chrome.win, event: { ...text.trusted, isTrusted: false }, keys: "g B" }), false);
  assert.equal(print_dialog().lent().start_print({ window: print.chrome.win, event: print.trusted, keys: "g x" }), false, "a start ran for keys no binding lists");
});

test("a print dialog with no system principal is no print dialog: chrome hints take gB there as in any dialog, and the print starts refuse", () => {
  const print = print_dialog({ system: false });
  assert.ok(print.type_binding().some((event) => event.prevented));
  assert.equal(print.tokens().length, 1);
  const other = print_dialog({ system: false });
  assert.equal(other.lent().start_print({ window: other.chrome.win, event: other.trusted, keys: "g B" }), false);
});

test("a page hint key in the print dialog asks for the action, and only a plain follow labels the dialog's controls there", async () => {
  const hinted = { page_hints: true, tree: { children: {}, hint_keys: ["f", "F"] } };
  for (const [action, filter, ok] of [["follow", undefined, true], ["follow", "links", false], ["yank", undefined, false], ["focus", "inputs", false]] as const) {
    const print = print_dialog({ state: hinted });
    assert.equal(print.lent().start_print_page({ window: print.chrome.win, event: print.trusted, keys: "f", count: 0 }), true);
    const wants = print.pushes("page_hints.want");
    assert.deepEqual(wants.map((args) => [args.keys, args.count]), [["f", 0]]);
    const id = print.send("page_hints.collect", { session: 5, start: wants[0]!.start, action, colors: "", ...(filter && { filter }) });
    await settle();
    const reply = print.reply(id);
    assert.equal(reply?.ok, ok, `${action} ${filter}`);
    if (!ok) assert.equal(reply?.error, "This hint does not run in the print dialog");
    else assert.ok(print.target_rows().length > 0, "a follow labelled nothing");
    assert.equal(print.held(), ok ? "chrome_hints" : undefined);
  }
  const unlisted = print_dialog({ state: hinted });
  assert.equal(unlisted.lent().start_print_page({ window: unlisted.chrome.win, event: unlisted.trusted, keys: "z", count: 0 }), false);
  const older = print_dialog();
  assert.equal(older.lent().start_print_page({ window: older.chrome.win, event: older.trusted, keys: "f", count: 0 }), false, "a start ran with an extension that answers no page hint start");
});

test("a settings sub-dialog inside about:preferences adds each frame's place to its buttons' boxes", async () => {
  const run = started((firefox) => browser_with_dialog(firefox, { nested: true }));
  run.type_binding();
  assert.equal((await run.collect_here(5))?.ok, true);
  assert.deepEqual(run.target_rows().map((row) => row.slice(1, 3)), [[500, 430], [600, 430]]);
});

test("a prompt that closes mid-session, or a switch to another tab, ends the session and releases the hold", async () => {
  for (const end of ["unload", "TabSelect", "dialog click"]) {
    const run = started(browser_with_dialog);
    run.type_binding();
    await run.collect_here(5);
    const chrome = run.chrome as unknown as { dialog_view: Node };
    if (end === "unload") chrome.dialog_view.fire("unload");
    else if (end === "dialog click") chrome.dialog_view.fire("mousedown");
    else run.chrome.win.fire("TabSelect");
    assert.deepEqual(run.pushes("chrome_hints.end"), [{ session: 5 }], end);
    assert.equal(run.chrome.layers().length, 0, end);
    assert.equal(run.held(), undefined, end);
    assert.equal(chrome.dialog_view.listener_total(), 0, `${end}: a listener stayed on the dialog`);
    assert.ok(!run.chrome.press("a").prevented, end);
  }
});

test("a pick in a prompt the page replaced is refused, so a page cannot slip another button under a label", async () => {
  const run = started(browser_with_dialog);
  run.type_binding();
  await run.collect_here(5);
  const rows = run.target_rows();
  await run.draw(5, [[rows[0]![0]!, "a"], [rows[1]![0]!, "s"]]);
  const chrome = run.chrome as unknown as { accept: Node };
  chrome.accept.remove();
  run.chrome.clock.now += 300;
  run.chrome.press("a");
  assert.equal((await run.pick(5, rows[0]![0]!))?.error, "The hint's target is gone");
  assert.equal(chrome.accept.clicks, 0);
});

test("Page Info labels its sections and its permission rows", async () => {
  const run = started(page_info);
  run.type_binding();
  assert.equal((await run.collect_here(5))?.ok, true);
  assert.deepEqual(run.target_rows().map((row) => row.slice(1, 3)), [[10, 10], [80, 10], [20, 120]]);
});

test("a session in the Library ends when a newly opened window takes the front, and the new window takes the binding too", async () => {
  const run = started(library);
  run.type_binding();
  await run.collect_here(5);
  const other = page_info(run.firefox);
  run.open_window(other);
  run.chrome.win.fire("deactivate");
  (run.firefox.Services.focus as { activeWindow: unknown }).activeWindow = other.win;
  assert.deepEqual(run.pushes("chrome_hints.end"), [{ session: 5 }]);
  assert.equal(run.held(), undefined);
  other.press("g");
  other.press("B");
  assert.equal(run.tokens().length, 2, "the new window does not take the binding");
  assert.equal(run.held(other.win), "chrome_hints");
  assert.equal((await run.collect_here(6))?.ok, true);
  assert.equal(other.layers().length, 1);
});

test("the module shutting down mid-start releases the hold and leaves no listener", () => {
  const run = started(library);
  run.type_binding();
  (run.firefox.Services.desertfox_browser_module as { shut_down(): void }).shut_down();
  assert.equal(run.held(), undefined);
  assert.equal(run.chrome.window_root.listener_total(), 0);
  assert.equal(run.chrome.win.listener_total(), 0);
});

test("a dialog off the short list, such as the application chooser or the certificate manager, takes no binding and gets no labels", async () => {
  for (const url of ["chrome://mozapps/content/handling/appChooser.xhtml", "chrome://pippki/content/certManager.xhtml"]) {
    const run = started((firefox) => browser_with_dialog(firefox, { url }));
    assert.ok(!run.type_binding().some((event) => event.prevented), `${url}: the binding was taken`);
    assert.deepEqual(run.tokens(), [], url);
    assert.equal(run.chrome.layers().length, 0, url);
  }
  const settings = started((firefox) => browser_with_dialog(firefox, { url: "chrome://browser/content/preferences/dialogs/languages.xhtml" }));
  settings.type_binding();
  assert.equal((await settings.collect_here(5))?.ok, true, "a settings sub-dialog lost its labels");
});

test("a click inside the dialog while the extension answers cancels the start and releases the hold", async () => {
  const run = started(browser_with_dialog);
  run.type_binding();
  (run.chrome as unknown as { dialog_view: Node }).dialog_view.fire("mousedown");
  assert.equal(run.held(), undefined, "a click in the dialog left the start holding the keys");
  assert.equal((await run.collect_here(5))?.error, "The hint key is stale");
  assert.equal(run.chrome.layers().length, 0);
});

test("a moz- widget gets one label, not one on the host and one on the control in its shadow root", async () => {
  const toggle = new Node("moz-toggle", { id: "toggle", box: box(20, 100) });
  const inner = new Node("button", { id: "toggle-inner", box: box(20, 100) });
  const shadow = new Node("#shadow");
  shadow.append(inner);
  shadow.host = toggle;
  toggle.openOrClosedShadowRoot = shadow;
  const run = started((firefox) => browser_with_dialog(firefox, { url: "chrome://browser/content/preferences/dialogs/languages.xhtml", extra: [toggle] }));
  run.type_binding();
  await run.collect_here(5);
  assert.equal(run.target_rows().length, 3, "the toggle got two labels, or the dialog's buttons lost theirs");
});

test("a tab prompt whose kind is not known yet takes no binding and gets no labels, while a login prompt does, its OK behind Enter", () => {
  const unknown = started((firefox) => browser_with_dialog(firefox, { prompt_type: "" }));
  assert.ok(!unknown.type_binding().some((event) => event.prevented), "a prompt with no kind took the binding");
  assert.deepEqual(unknown.tokens(), []);
  for (const prompt_type of ["promptUserAndPass", "alert"]) {
    const run = started((firefox) => browser_with_dialog(firefox, { prompt_type }));
    run.type_binding();
    assert.equal(run.tokens().length, 1, `${prompt_type} lost the binding`);
  }
});
