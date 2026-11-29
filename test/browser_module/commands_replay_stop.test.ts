// The module's end of a macro replay that reached a tab with no page code (the state's `replay`): it holds the keys the tree binds, runs them once the replay finished, drops them otherwise, and sends Escape as `macro.replay_stop`.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION, MODULE_TO_EXTENSION_KINDS, validate_message } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids, scope_tree_of } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { COMMANDS_FILE, create_firefox, IME_ENABLED, key_event, PAGE_KEYS_FILE, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";

const DEFAULT_TREE = scope_tree_of(
  compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled,
  locked_page_command_ids(registry.list()),
  (id, args) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  },
);
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const SCROLL_MESSAGE = "desertfox-browser-module:scroll";

function started() {
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE), [PAGE_KEYS_FILE]: source_of(PAGE_KEYS_FILE) } });
  firefox.start_extension();
  const window = firefox.make_window();
  window.load();
  const tab = window.add_tab();
  const other = window.add_tab();
  window.select(tab.tab);
  const tab_id = firefox.tab_id_of(tab.tab);
  const replay = (field: unknown) => firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, tree: DEFAULT_TREE, ...(field !== undefined && { replay: field }) });
  replay(undefined);
  const press = (key: string, patch: Partial<FakeEvent> = {}) => window.press(key_event(key, { target: tab.browser, originalTarget: tab.browser, ...patch }));
  const messages = () => (firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { kind?: string; args?: unknown }[];
  const sent = (kind: string) => messages().filter((message) => message.kind === kind).map((message) => plain(message.args));
  const scrolls = () => firefox.sent_to_frames.filter((each) => each.name === SCROLL_MESSAGE).length;
  return { firefox, window, tab, other, tab_id, replay, press, sent, scrolls, messages };
}

test("while a replay holds the tab, a key the tree does not bind goes to the page, until a held binding may change the mode", () => {
  const { replay, press, tab_id, scrolls } = started();
  replay({ tabs: [tab_id] });
  assert.equal(press("F7").prevented, false, "a key the tree does not bind is the page's");
  assert.equal(press("j").prevented, true, "a bound key is spent, not run");
  assert.equal(scrolls(), 0);
  assert.equal(press("F7").prevented, true, "behind a held binding every key waits, as on a web page");
});

test("the held keys run in order once the replay finished every step, and the clear after it runs nothing again", () => {
  const { replay, press, tab_id, scrolls } = started();
  replay({ tabs: [tab_id] });
  press("j");
  press("2");
  press("j");
  assert.equal(scrolls(), 0);
  replay({ tabs: [tab_id], finished: true });
  assert.equal(scrolls(), 3, "j, then 2j as two runs of the count");
  replay(undefined);
  assert.equal(scrolls(), 3);
  press("j");
  assert.equal(scrolls(), 4, "with no replay the key runs at once");
});

test("Escape sends macro.replay_stop with the tab once, drops what the tab held, and its auto-repeat sends no more", () => {
  const { replay, press, tab_id, sent, scrolls, messages } = started();
  replay({ tabs: [tab_id] });
  press("j");
  assert.equal(press("Escape").prevented, true);
  press("Escape", { repeat: true });
  assert.deepEqual(sent("macro.replay_stop"), [{ tab_id }]);
  for (const message of messages()) assert.ok(validate_message(message, MODULE_TO_EXTENSION_KINDS).ok, "the extension takes the request");
  replay({ tabs: [tab_id], finished: true });
  assert.equal(scrolls(), 0, "the held j went with the Escape");
});

test("a stopped or failed replay, or a background restart, drops the held keys: the field goes with no finished", () => {
  const { replay, press, tab_id, scrolls } = started();
  replay({ tabs: [tab_id] });
  press("j");
  replay(undefined);
  replay({ tabs: [tab_id], finished: true });
  assert.equal(scrolls(), 0);
});

test("a tab the replay did not reach, a replay that closed the tab's entry and Escape after the end take keys as usual", () => {
  const { replay, press, tab_id, sent, scrolls } = started();
  replay({ tabs: [tab_id + 100] });
  press("j");
  assert.equal(scrolls(), 1);
  replay({ tabs: [tab_id] });
  press("j");
  replay({ tabs: [] });
  replay({ tabs: [tab_id], finished: true });
  assert.equal(scrolls(), 1, "the tab left the list, which drops its keys");
  replay({ tabs: [tab_id], finished: true });
  press("Escape");
  assert.deepEqual(sent("macro.replay_stop"), [], "a finished replay holds nothing and stops nothing");
});

test("keys held on a tab the user left before the end are dropped, as a page that hides drops them", () => {
  const { replay, press, tab_id, window, other, scrolls } = started();
  replay({ tabs: [tab_id] });
  press("j");
  window.select(other.tab);
  replay({ tabs: [tab_id], finished: true });
  assert.equal(scrolls(), 0);
});

test("the module turning off drops the held keys", () => {
  const { replay, press, tab_id, firefox, scrolls } = started();
  replay({ tabs: [tab_id] });
  press("j");
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: false, keys: [], tabs: {}, tree: DEFAULT_TREE, replay: { tabs: [tab_id] } });
  replay({ tabs: [tab_id], finished: true });
  assert.equal(scrolls(), 0);
});

test("in a text field keys are never held, and Escape still stops the replay", () => {
  const { replay, press, tab_id, window, sent } = started();
  replay({ tabs: [tab_id] });
  window.win.windowUtils.IMEStatus = IME_ENABLED;
  assert.equal(press("j").prevented, false, "the field types the letter");
  press("Escape");
  assert.deepEqual(sent("macro.replay_stop"), [{ tab_id }]);
});

test("a key that goes to the page between held keys breaks the sequence, so g, an unbound key, g runs no gg", () => {
  const { replay, press, tab_id, scrolls } = started();
  replay({ tabs: [tab_id] });
  press("g");
  assert.equal(press("F7").prevented, false, "the unbound key goes to the page");
  assert.equal(press("g").prevented, true, "the g after the break is held on its own");
  replay({ tabs: [tab_id], finished: true });
  assert.equal(scrolls(), 0, "the two g's never meet");
});

test("Backspace waits as on a web page, and so does every key behind it", () => {
  const { replay, press, tab_id } = started();
  replay({ tabs: [tab_id] });
  assert.equal(press("Backspace").prevented, true);
  assert.equal(press("F7").prevented, true, "behind a held Backspace every key waits");
});
