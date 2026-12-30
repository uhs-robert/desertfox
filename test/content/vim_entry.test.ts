// The entry into vim mode through the real handlers: Escape (the `mode.escape` command) with the setting on, `vim.enter`, and which boxes qualify. A fake document stands in for the page.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { bundles } from "../../src/content/bundles.ts";
import { set_editable_rules } from "../../src/content/editable.ts";
import { vim_enter } from "../../src/content/handlers/vim.ts";
import { mode_escape } from "../../src/content/handlers/mode.ts";
import { create_part_reports, page_mode, shown_mode } from "../../src/content/page_mode.ts";

class FakeElement {
  blurred = false;
  blur() {
    this.blurred = true;
    page_state.activeElement = body;
  }
}
class FakeBox extends FakeElement {
  disabled = false;
  validity = { badInput: false };
  roots: string[] = [];
  closest(selector: string) {
    return this.roots.some((root) => selector.split(",").includes(root)) ? { matches: (own: string) => this.roots.includes(own) } : null;
  }
}
class FakeTextArea extends FakeBox {}
class FakeInput extends FakeBox {
  type: string;
  // Email and number have no caret API. `root` and `direction` stand for the shadow root that holds the field and its computed text direction.
  selectionStart: number | null;
  root: { mode?: string } = {};
  direction = "ltr";
  constructor(type = "text") {
    super();
    this.type = type;
    this.selectionStart = /^(?:email|number)$/.test(type) ? null : 0;
  }
  getRootNode() {
    return this.root;
  }
}
const body = new FakeElement();
const page_state = { activeElement: body as unknown, body: body as unknown, querySelector: () => null as unknown };
const runtime = { in_panel: undefined, in_sidebar: undefined, sendMessage: async () => undefined };
Object.assign(globalThis, { getComputedStyle: (element: FakeInput) => ({ direction: element.direction }), document: page_state, HTMLElement: FakeElement, HTMLTextAreaElement: FakeTextArea, HTMLInputElement: FakeInput, window: { frameElement: null }, browser: { runtime } });

const focus = (element: FakeElement) => {
  page_state.activeElement = element;
  page_mode.set_mode_("normal");
  page_mode.focus_entered_editable_();
};

// The load that every entry asks for: a test can make it answer false.
const loads: { requested: string[]; answer: boolean } = { requested: [], answer: true };
bundles.connect({
  request_bundle_: async (name) => (loads.requested.push(name), name === "vim" ? loads.answer : true),
  on_idle_: () => {},
  hold_first_: () => {}, drop_held_: () => {},
  show_error_: () => {},
  set_mode_: page_mode.set_mode_,
});

beforeEach(() => {
  loads.requested = [];
  loads.answer = true;
  page_state.activeElement = body;
  page_mode.set_mode_("normal");
  set_editable_rules({});
});

// The toast of a failed start. The module hint belongs only to a bundle that did not load.
const toast_after_entry = async (): Promise<string[]> => {
  const toasts: string[] = [];
  bundles.api.register_handler_("ui.toast", (args) => void toasts.push(String(args.message)));
  focus(new FakeTextArea());
  vim_enter.run({}, false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  return toasts;
};

// Runs first: a bundle that loaded once is never asked for again, so a load that fails needs a page that has not loaded it.
test("a vim bundle that does not load says so and names the module update", async () => {
  loads.answer = false;
  const toasts = await toast_after_entry();
  assert.equal(toasts.length, 1);
  assert.match(toasts[0]!, /^DesertFox could not load vim\..*:browser_module\.update/);
  assert.deepEqual(loads.requested, ["vim"], "the entry asked for the bundle");
  assert.equal(page_mode.get_mode_(), "insert", "the box still types");
  assert.equal(page_mode.in_vim_(), false);
});

test("with the setting on, mode.escape in a text box enters vim mode and keeps the focus", () => {
  set_editable_rules({ vim_on_escape: true });
  const box = new FakeTextArea();
  focus(box);
  assert.equal(page_mode.get_mode_(), "insert");
  mode_escape.run({}, false);
  assert.equal(page_mode.get_mode_(), "vim");
  assert.equal(page_state.activeElement, box);
  mode_escape.run({}, false);
  assert.equal(page_mode.get_mode_(), "normal");
  assert.equal(box.blurred, true);
});

test("with the setting off, mode.escape leaves the box as before", () => {
  const box = new FakeTextArea();
  focus(box);
  mode_escape.run({}, false);
  assert.equal(page_mode.get_mode_(), "normal");
  assert.equal(box.blurred, true);
});

test("the setting is read at each run, so a change applies to the next Escape", () => {
  const box = new FakeTextArea();
  focus(box);
  set_editable_rules({ vim_on_escape: true });
  mode_escape.run({}, false);
  assert.equal(page_mode.get_mode_(), "vim");
  set_editable_rules({});
  mode_escape.run({}, false);
  assert.equal(page_mode.get_mode_(), "normal");
});

test("a field that cannot take the mode leaves on the first Escape", () => {
  set_editable_rules({ vim_on_escape: true });
  for (const element of [new FakeInput("date"), Object.assign(new FakeInput("number"), { validity: { badInput: true } }), Object.assign(new FakeTextArea(), { disabled: true })]) {
    focus(element);
    mode_escape.run({}, false);
    assert.equal(page_mode.get_mode_(), "normal");
  }
});

test("the box types text, search, url, tel and password qualify, and email and number through the virtual caret", () => {
  for (const type of ["text", "search", "url", "tel", "password", "email", "number"]) {
    focus(new FakeInput(type));
    assert.deepEqual(vim_enter.run({}, false), undefined, type);
    assert.equal(page_mode.get_mode_(), "vim", type);
  }
});

test("an email or number field in a closed shadow root or with right-to-left text stays insert only, and the badge says so", () => {
  set_editable_rules({ vim_on_escape: true });
  for (const type of ["email", "number"]) {
    for (const field of [Object.assign(new FakeInput(type), { root: { mode: "closed" } }), Object.assign(new FakeInput(type), { direction: "rtl" })]) {
      focus(field);
      assert.equal(shown_mode(), "insert", type);
      assert.equal((vim_enter.run({}, false) as { ok: boolean }).ok, false, type);
      assert.equal(page_mode.get_mode_(), "insert", type);
    }
    focus(Object.assign(new FakeInput(type), { root: { mode: "open" } }));
    assert.deepEqual(vim_enter.run({}, false), undefined, `${type} in an open root`);
  }
  const rtl_text = Object.assign(new FakeInput("text"), { direction: "rtl" });
  focus(rtl_text);
  assert.deepEqual(vim_enter.run({}, false), undefined, "a field with a caret API draws nothing, so its direction does not matter");
});

test("the hidden textarea of CodeMirror 5, Ace and Monaco qualifies, and a field in a CodeMirror 6 editor that runs its own vim does not", () => {
  for (const root of [".CodeMirror", ".ace_editor", ".monaco-editor"]) {
    const box = new FakeTextArea();
    box.roots = [root];
    focus(box);
    assert.deepEqual(vim_enter.run({}, false), undefined, root);
    assert.equal(page_mode.get_mode_(), "vim", root);
  }
  const cm6 = new FakeTextArea();
  cm6.roots = [".cm-editor:has(.cm-vimCursorLayer)"];
  focus(cm6);
  assert.equal((vim_enter.run({}, false) as { ok: boolean }).ok, false);
  assert.equal(page_mode.get_mode_(), "insert");
});

test("vim.enter in a field that cannot take the mode refuses with a message and stays in insert mode", () => {
  focus(new FakeInput("date"));
  const outcome = vim_enter.run({}, false) as { ok: boolean; message: string };
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /No Vim editing in this field/);
  assert.equal(page_mode.get_mode_(), "insert");
});

test("a held Escape enters the mode once and its auto-repeat leaves nothing", () => {
  set_editable_rules({ vim_on_escape: true });
  const box = new FakeTextArea();
  focus(box);
  mode_escape.run({}, false);
  assert.equal(page_mode.get_mode_(), "vim");
  for (let repeat = 0; repeat < 3; repeat++) mode_escape.run({}, true);
  assert.equal(page_mode.get_mode_(), "vim");
  assert.equal(box.blurred, false);
  mode_escape.run({}, false);
  assert.equal(page_mode.get_mode_(), "normal");
});

test("a vim bundle that registers no start handler sends the box back to insert mode, so it still types", async () => {
  const box = new FakeTextArea();
  focus(box);
  vim_enter.run({}, false);
  assert.equal(page_mode.get_mode_(), "vim");
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(page_mode.get_mode_(), "insert");
});

// The insert that the session starts with `i`, `a`, `o` or a change key: the mode is insert, entered from vim mode.
const enter_session = (box: FakeBox) => {
  focus(box);
  assert.deepEqual(vim_enter.run({}, false), undefined);
  assert.equal(page_mode.get_mode_(), "vim");
};
const insert_in_session = () => {
  page_mode.set_mode_("insert");
  assert.equal(page_mode.get_mode_(), "insert");
  assert.equal(page_mode.in_vim_(), true);
};

for (const on of [true, false]) {
  test(`Escape from the insert of a session returns to vim mode with the setting ${on ? "on" : "off"}, and Escape from vim mode ends the session`, () => {
    set_editable_rules(on ? { vim_on_escape: true } : {});
    const box = new FakeTextArea();
    enter_session(box);
    for (let round = 0; round < 2; round++) {
      insert_in_session();
      mode_escape.run({}, false);
      assert.equal(page_mode.get_mode_(), "vim");
      assert.equal(box.blurred, false);
    }
    mode_escape.run({}, false);
    assert.equal(page_mode.get_mode_(), "normal");
    assert.equal(page_mode.in_vim_(), false);
    assert.equal(box.blurred, true);
  });
}

test("the session asks the bundle to step the caret back only on the return from an insert", async () => {
  const starts: unknown[] = [];
  const connected = bundles.run_command_;
  (bundles as { run_command_: unknown }).run_command_ = async (id: string, _bundle: string, args: unknown) => (id === "vim.start" && starts.push(args), { ok: true });
  try {
    const box = new FakeTextArea();
    enter_session(box);
    insert_in_session();
    mode_escape.run({}, false);
    assert.deepEqual(starts, [{ back: undefined }, { back: 1 }]);
  } finally {
    (bundles as { run_command_: unknown }).run_command_ = connected;
  }
});

test("focus leaving the field in the insert of a session ends it, and the same field focused again starts in plain insert", () => {
  const box = new FakeTextArea();
  enter_session(box);
  insert_in_session();
  page_state.activeElement = body;
  page_mode.focus_left_editable_();
  assert.equal(page_mode.get_mode_(), "normal");
  assert.equal(page_mode.in_vim_(), false);
  page_state.activeElement = box;
  page_mode.focus_entered_editable_();
  assert.equal(page_mode.get_mode_(), "insert");
  assert.equal(page_mode.in_vim_(), false);
  mode_escape.run({}, false);
  assert.equal(page_mode.get_mode_(), "normal");
  assert.equal(box.blurred, true);
});

test("a field disabled in the insert of a session ends it, and removed ends it with the focus", () => {
  const box = new FakeTextArea();
  enter_session(box);
  insert_in_session();
  box.disabled = true;
  page_mode.leave_vim_();
  assert.equal(page_mode.in_vim_(), false);
  assert.equal(page_mode.get_mode_(), "insert");
  mode_escape.run({}, false);
  assert.equal(page_mode.get_mode_(), "normal");

  const gone = new FakeTextArea();
  enter_session(gone);
  insert_in_session();
  page_state.activeElement = body;
  page_mode.focus_left_editable_();
  assert.equal(page_mode.in_vim_(), false);
  assert.equal(page_mode.get_mode_(), "normal");
});

test("a change of the setting in a session changes nothing about it", () => {
  set_editable_rules({ vim_on_escape: true });
  const box = new FakeTextArea();
  enter_session(box);
  set_editable_rules({});
  insert_in_session();
  mode_escape.run({}, false);
  assert.equal(page_mode.get_mode_(), "vim");
  set_editable_rules({ vim_on_escape: true });
  insert_in_session();
  mode_escape.run({}, false);
  assert.equal(page_mode.get_mode_(), "vim");
  set_editable_rules({});
  mode_escape.run({}, false);
  assert.equal(page_mode.get_mode_(), "normal");
});

for (const on of [true, false]) {
  test(`a held Escape returns from insert to vim mode once, then ends nothing and leaves on a new press, with the setting ${on ? "on" : "off"}`, () => {
    set_editable_rules(on ? { vim_on_escape: true } : {});
    const box = new FakeTextArea();
    enter_session(box);
    insert_in_session();
    mode_escape.run({}, false);
    for (let repeat = 0; repeat < 3; repeat++) mode_escape.run({}, true);
    assert.equal(page_mode.get_mode_(), "vim");
    assert.equal(box.blurred, false);
    mode_escape.run({}, false);
    assert.equal(page_mode.get_mode_(), "normal");
    for (let repeat = 0; repeat < 3; repeat++) mode_escape.run({}, true);
    assert.equal(page_mode.get_mode_(), "normal");
  });
}

test("a field focused fresh starts in plain insert, and its Escape does not return to vim mode with the setting off", () => {
  focus(new FakeTextArea());
  assert.equal(page_mode.in_vim_(), false);
  mode_escape.run({}, false);
  assert.equal(page_mode.get_mode_(), "normal");
});

test("a field focused after the session field went away starts in plain insert, in vim mode and in the insert of a session", () => {
  for (const in_insert of [false, true]) {
    const gone = new FakeTextArea();
    enter_session(gone);
    if (in_insert) insert_in_session();
    // The page removed the field, so no focusout reached the mode, and the user focuses another field.
    const next = new FakeTextArea();
    page_state.activeElement = next;
    page_mode.focus_entered_editable_();
    assert.equal(page_mode.get_mode_(), "insert", `in_insert ${in_insert}`);
    assert.equal(page_mode.in_vim_(), false, `in_insert ${in_insert}`);
    mode_escape.run({}, false);
    assert.equal(page_mode.get_mode_(), "normal", "Escape in the new field leaves it, as in a field focused fresh");
    assert.equal(next.blurred, true);
  }
});

test("mode.set insert in the insert of a session does not make the insert manual, so the field still ends it", () => {
  enter_session(new FakeTextArea());
  insert_in_session();
  page_mode.set_mode_("insert");
  assert.equal(page_mode.is_manual_insert_(), false);
  page_mode.focus_left_editable_();
  assert.equal(page_mode.in_vim_(), false);
  assert.equal(page_mode.get_mode_(), "normal");
});

test("a repeat focus event of the session's own field keeps the session", () => {
  const box = new FakeTextArea();
  enter_session(box);
  insert_in_session();
  page_mode.focus_entered_editable_();
  assert.equal(page_mode.in_vim_(), true);
  assert.equal(page_mode.get_mode_(), "insert");
});

test("the badge names the session insert, and the one-shot normal prefix shows normal mode over it", () => {
  const box = new FakeTextArea();
  enter_session(box);
  assert.equal(page_mode.badge_mode_(true), "vim");
  insert_in_session();
  assert.equal(page_mode.badge_mode_(), "vim_insert");
  assert.equal(page_mode.badge_mode_(true), "vim_insert");
  page_mode.arm_once_();
  assert.equal(page_mode.badge_mode_(true), "normal", "the badge follows the key mode");
  assert.equal(page_mode.badge_mode_(), "vim_insert", "the report follows the runtime mode");
  page_mode.take_once_();
  focus(new FakeTextArea());
  assert.equal(page_mode.badge_mode_(), "insert", "plain insert stays insert");
});

test("a fresh field shows the insert of a session only where vim mode takes it and Escape enters it", () => {
  const shown_after_focus = (element: FakeElement, on = true) => {
    set_editable_rules(on ? { vim_on_escape: true } : {});
    focus(element);
    return shown_mode();
  };
  assert.equal(shown_after_focus(new FakeTextArea()), "vim_insert");
  assert.equal(shown_mode(true), "vim_insert");
  assert.equal(page_mode.badge_mode_(), "insert", "the session itself has not started");
  assert.equal(shown_after_focus(new FakeInput("text")), "vim_insert");
  assert.equal(shown_after_focus(new FakeInput("date")), "insert", "a field vim mode refuses");
  assert.equal(shown_after_focus(Object.assign(new FakeInput("number"), { validity: { badInput: true } })), "insert", "a number field that shows no number");
  const editor = new FakeTextArea();
  editor.roots = [".cm-editor:has(.cm-vimCursorLayer)"];
  assert.equal(shown_after_focus(editor), "insert", "a field in an editor that runs its own vim");
  for (const root of [".CodeMirror", ".ace_editor", ".monaco-editor"]) {
    editor.roots = [root];
    assert.equal(shown_after_focus(editor), "vim_insert", `the hidden textarea of ${root}, which may still refuse once its bundle is in`);
  }
  assert.equal(shown_after_focus(new FakeTextArea(), false), "insert", "the setting off");
  set_editable_rules({ vim_on_escape: true });
  assert.equal(shown_mode(), "vim_insert", "a reply that turns the setting on shows it at once");
  page_mode.arm_once_();
  assert.equal(shown_mode(true), "normal", "the one-shot normal prefix still wins");
  page_mode.take_once_();
});

test("escape_to_page hands Escape to the page, so a fresh field keeps INSERT, and a real session keeps its part", () => {
  set_editable_rules({ vim_on_escape: true, escape_to_page: true });
  focus(new FakeTextArea());
  assert.equal(shown_mode(), "insert");
  assert.equal(page_mode.enter_vim_(), true);
  page_mode.set_mode_("insert");
  assert.equal(shown_mode(), "vim_insert");
});

test("the part is sent again when a reply, or a field that stopped qualifying, moves it", () => {
  let sends = 0;
  const parts = create_part_reports(() => sends++);
  const box = new FakeInput("text");
  focus(box);
  parts.mark_();
  parts.sync_();
  assert.equal(sends, 0, "setting off, nothing moved");
  set_editable_rules({ vim_on_escape: true });
  parts.sync_();
  assert.equal(sends, 1, "a keymap reply that turns the setting on");
  parts.mark_();
  parts.sync_();
  assert.equal(sends, 1, "reported, so nothing more");
  box.type = "date";
  assert.equal(shown_mode(), "insert");
  parts.sync_();
  assert.equal(sends, 2, "a field that changed its type with no focus event");
});

test("the display listens when a session ends with no change of mode, so the part is reported again", () => {
  let displays = 0;
  page_mode.listen_display_(() => displays++);
  const box = new FakeTextArea();
  enter_session(box);
  insert_in_session();
  displays = 0;
  box.disabled = true;
  page_mode.leave_vim_();
  assert.equal(page_mode.badge_mode_(), "insert");
  assert.equal(displays, 1);
  page_mode.leave_vim_();
  assert.equal(displays, 1, "a second call changes nothing");
  page_mode.listen_display_(() => {});
});

test("a vim start that fails after the bundle loaded shows its own message and no module hint", async () => {
  bundles.api.register_handler_("vim.start", () => ({ ok: false, message: "The field has no cursor" }));
  const toasts = await toast_after_entry();
  assert.deepEqual(toasts, ["The field has no cursor"]);
});

test("a start that fails late in one field does not end the session of the next field", async () => {
  const answers: ((outcome: { ok: false; message: string }) => void)[] = [];
  bundles.api.register_handler_("vim.start", () => new Promise((resolve) => answers.push(resolve)));
  focus(new FakeTextArea());
  vim_enter.run({}, false);
  focus(new FakeTextArea());
  vim_enter.run({}, false);
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(answers.length, 2);
  answers[0]!({ ok: false, message: "late" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(page_mode.get_mode_(), "vim", "the first field's failure left the second session alone");
  answers[1]!({ ok: false, message: "late" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(page_mode.get_mode_(), "insert", "the failure of the field in session ends it");
});
