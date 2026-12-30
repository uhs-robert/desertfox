import assert from "node:assert/strict";
import { test } from "node:test";
import { answer_register_request, create_register_store, describe_value } from "../../src/background/register_store.ts";
import { wire_private_cleanup } from "../../src/background/store_turns.ts";
import type { RegisterArea } from "../../src/background/register_store.ts";
import { ADDON_UNNAMED_REGISTERS_PRIVATE_STORAGE_KEY, ADDON_UNNAMED_REGISTERS_STORAGE_KEY, CLIPBOARD_REGISTER_STORAGE_KEY, REGISTER_MEMORY_STORAGE_PREFIX, REGISTER_PRIVATE_STORAGE_PREFIX, REGISTER_STORAGE_PREFIX, UNNAMED_REGISTER_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import type { BoundInvocation } from "../../src/shared/invocation.ts";
import { charwise } from "../../src/shared/register_names.ts";
import type { RegisterText } from "../../src/shared/register_names.ts";
import { ADDON, NORMAL, PRIVATE } from "../support/text_origins.ts";

function fake_area(values = new Map<string, unknown>()) {
  const area = {
    get: async (keys?: string | string[] | null) => {
      const wanted = keys === null || keys === undefined ? [...values.keys()] : typeof keys === "string" ? [keys] : keys;
      return Object.fromEntries(wanted.filter((key) => values.has(key)).map((key) => [key, structuredClone(values.get(key))]));
    },
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => values.set(key, structuredClone(value))),
    remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => values.delete(key)),
  } as unknown as RegisterArea;
  return { area, values };
}

// One browser: a local area, a session area and a clipboard, which every store view below shares.
function make_browser() {
  const local = fake_area();
  const session = fake_area();
  const clipboard = { text: "", reads: 0, fail: false };
  const deps = {
    local: () => local.area,
    session: () => session.area,
    clipboard: {
      read: async () => {
        clipboard.reads += 1;
        if (clipboard.fail) throw new Error("denied");
        return clipboard.text;
      },
      write: async (text: string) => void (clipboard.text = text),
    },
  };
  return { local, session, clipboard, deps, store: create_register_store(deps) };
}

const OWN_BASE = "moz-extension://own/";
const WEB = { url: "https://example.org/", frameId: 0, tab: { url: "https://example.org/", incognito: false } };
const WEB_PRIVATE = { ...WEB, tab: { ...WEB.tab, incognito: true } };

const step = (id: string): BoundInvocation => ({ id });

test("a named register reads back what was written, and an empty one reads as nothing", async () => {
  const { store, local } = make_browser();
  await store.write("a", charwise("hello"), NORMAL);
  assert.deepEqual(await store.read("a", false), charwise("hello"));
  assert.equal(await store.read("b", false), undefined);
  assert.deepEqual([...local.values.keys()], [`${REGISTER_STORAGE_PREFIX}a`]);
});

test("an uppercase name appends to the lowercase register and reads it", async () => {
  const { store } = make_browser();
  await store.write("A", charwise("one"), NORMAL);
  await store.write("A", charwise(" two"), NORMAL);
  assert.deepEqual(await store.read("a", false), charwise("one two"));
  assert.deepEqual(await store.read("A", false), charwise("one two"));
});

test("steps append to steps, and text and steps do not mix", async () => {
  const { store } = make_browser();
  await store.write("m", [step("scroll.top")], NORMAL);
  await store.write("M", [step("tab.next")], NORMAL);
  assert.deepEqual(await store.read("m", false), [step("scroll.top"), step("tab.next")]);
  await assert.rejects(store.write("M", charwise("text"), NORMAL), /holds a macro, so text cannot join it/);
  await store.write("t", charwise("text"), NORMAL);
  await assert.rejects(store.write("T", [step("tab.next")], NORMAL), /holds text, so steps cannot join it/);
  assert.deepEqual(await store.read("t", false), charwise("text"));
});

test("the black hole keeps nothing and reads as nothing", async () => {
  const { store, local } = make_browser();
  await store.write("_", charwise("gone"), NORMAL);
  assert.equal(await store.read("_", false), undefined);
  assert.equal(local.values.size, 0);
});

test("the plus register reads and writes the system clipboard and keeps no register, only the kind of its last write in memory", async () => {
  const { store, local, session, clipboard } = make_browser();
  await store.write("+", charwise("from a register"), NORMAL);
  assert.equal(clipboard.text, "from a register");
  clipboard.text = "typed elsewhere";
  assert.deepEqual(await store.read("+", false), charwise("typed elsewhere"));
  await store.write("+", charwise("private text"), PRIVATE);
  assert.equal(clipboard.text, "private text");
  assert.equal(local.values.size, 0);
  assert.deepEqual([...session.values.keys()], [CLIPBOARD_REGISTER_STORAGE_KEY]);
  await assert.rejects(store.write("+", [step("tab.next")], NORMAL), /text only/);
});

test("a clipboard the browser refuses fails the read and leaves the list without a plus row", async () => {
  const { store, clipboard } = make_browser();
  await store.write("a", charwise("x"), NORMAL);
  clipboard.fail = true;
  await assert.rejects(store.read("+", false), /denied/);
  assert.deepEqual(await store.items(false), [{ name: "a", description: "x" }]);
});

test("the search registers store like a named one, on disk", async () => {
  const { store, local } = make_browser();
  await store.write("/", charwise("needle"), NORMAL);
  await store.write("/:direction", charwise("back"), NORMAL);
  assert.deepEqual(await store.read("/", false), charwise("needle"));
  assert.deepEqual(await store.read("/:direction", false), charwise("back"));
  assert.deepEqual([...local.values.keys()].sort(), [`${REGISTER_STORAGE_PREFIX}/`, `${REGISTER_STORAGE_PREFIX}/:direction`]);
});

test("the unnamed register lives in memory only: never on disk, gone with the session, and a web write or yank keeps it", async () => {
  const browser = make_browser();
  await browser.store.write('"', charwise("written"), NORMAL);
  await browser.store.yank("a", charwise("yanked"), NORMAL);
  assert.deepEqual(await browser.store.read('"', false), charwise("yanked"));
  assert.deepEqual([...browser.local.values.keys()], [`${REGISTER_STORAGE_PREFIX}a`]);
  assert.deepEqual(browser.session.values.get(UNNAMED_REGISTER_STORAGE_KEY), charwise("yanked"));
  assert.deepEqual(await create_register_store(browser.deps).read('"', false), charwise("yanked"), "a background that restarts alone keeps it");
  assert.deepEqual((await browser.store.items(false)).map((row) => row.name), ['"', "a"]);
  browser.session.values.clear();
  assert.equal(await create_register_store(browser.deps).read('"', false), undefined, "a restart of Firefox drops it");
  assert.deepEqual(await create_register_store(browser.deps).read("a", false), charwise("yanked"));
});

test("a web write that drops another register's memory value leaves the unnamed value", async () => {
  const browser = make_browser();
  await browser.store.yank("a", charwise("entry"), ADDON);
  await browser.store.yank("", charwise("web"), NORMAL);
  await browser.store.write("a", charwise("web a"), NORMAL);
  assert.deepEqual(await browser.store.read('"', false), charwise("web"));
  assert.deepEqual(await browser.store.read("a", false), charwise("web a"));
});

test("a yank and a write that race leave the unnamed register with the last one sent", async () => {
  const browser = make_browser();
  await Promise.all([browser.store.yank("a", charwise("first"), NORMAL), browser.store.write('"', charwise("second"), NORMAL), browser.store.write("a", charwise("third"), NORMAL)]);
  assert.deepEqual(await browser.store.read('"', false), charwise("second"));
  assert.deepEqual(await browser.store.read("a", false), charwise("third"));
});

test("the start-time removal drops the old disk yank, is safe to repeat, and an early yank keeps its value", async () => {
  const browser = make_browser();
  browser.local.values.set(`${REGISTER_STORAGE_PREFIX}"`, "old yank");
  browser.local.values.set(`${REGISTER_STORAGE_PREFIX}a`, "named");
  assert.equal(await browser.store.read('"', false), undefined, "the old disk value is never read");
  await Promise.all([browser.store.yank("", charwise("early"), NORMAL), browser.store.drop_unnamed_from_disk(), browser.store.drop_unnamed_from_disk()]);
  await browser.store.drop_unnamed_from_disk();
  assert.deepEqual(await browser.store.read('"', false), charwise("early"));
  assert.deepEqual([...browser.local.values.keys()], [`${REGISTER_STORAGE_PREFIX}a`]);
});

test("a private yank leaves the normal unnamed register alone", async () => {
  const browser = make_browser();
  await browser.store.yank("", charwise("normal"), NORMAL);
  await browser.store.yank("", charwise("private"), PRIVATE);
  assert.deepEqual(await browser.store.read('"', false), charwise("normal"));
  assert.deepEqual(await browser.store.read('"', true), charwise("private"));
  assert.deepEqual(browser.session.values.get(`${REGISTER_PRIVATE_STORAGE_PREFIX}"`), charwise("private"));
});

test("a name that is not a register refuses on read and write", async () => {
  const { store } = make_browser();
  for (const name of ["", "ab", "1", "@", "-", "//"]) {
    await assert.rejects(store.read(name, false), /No register named/);
    await assert.rejects(store.write(name, charwise("x"), NORMAL), /No register named/);
  }
});

test("a private window keeps its registers apart from the normal ones, in the session area", async () => {
  const { store, local, session } = make_browser();
  await store.write("a", charwise("normal"), NORMAL);
  await store.write("a", charwise("private"), PRIVATE);
  assert.deepEqual(await store.read("a", false), charwise("normal"));
  assert.deepEqual(await store.read("a", true), charwise("private"));
  assert.deepEqual([...local.values.keys()], [`${REGISTER_STORAGE_PREFIX}a`]);
  assert.deepEqual([...session.values.keys()], [`${REGISTER_PRIVATE_STORAGE_PREFIX}a`]);
  await store.write("b", charwise("only normal"), NORMAL);
  assert.equal(await store.read("b", true), undefined);
  assert.deepEqual(await store.items(true), [{ name: "a", description: "private" }]);
});

test("closing the last private window drops the private registers and keeps the normal ones", async () => {
  const { store, session } = make_browser();
  session.values.set("desertfox_last_repeat_private", [step("tab.next")]);
  await store.write("a", charwise("normal"), NORMAL);
  await store.write("p", charwise("private"), PRIVATE);
  let private_windows = 2;
  const has_private_window = async () => private_windows > 0;
  private_windows = 1;
  await store.clear_private_without_window(has_private_window);
  assert.deepEqual(await store.read("p", true), charwise("private"));
  private_windows = 0;
  await store.clear_private_without_window(has_private_window);
  assert.equal(await store.read("p", true), undefined);
  assert.deepEqual(await store.read("a", false), charwise("normal"));
  assert.deepEqual([...session.values.keys()], ["desertfox_last_repeat_private"]);
});

test("a store built later over the same storage sees what an earlier one wrote", async () => {
  const first = make_browser();
  await first.store.write("a", charwise("kept"), NORMAL);
  const second = create_register_store(first.deps);
  assert.deepEqual(await second.read("a", false), charwise("kept"));
  await second.write("A", charwise(" more"), NORMAL);
  assert.deepEqual(await first.store.read("a", false), charwise("kept more"));
});

test("appends from two tabs at once both land", async () => {
  const { store } = make_browser();
  await Promise.all(["1", "2", "3", "4"].map((text) => store.write("A", charwise(text), NORMAL)));
  assert.equal(((await store.read("a", false)) as RegisterText).text.length, 4);
});

// A macro can be played as soon as the page has the keymap of the stopped recording, which is before its write is done.
test("a macro read that follows a write at once waits for it, however slow the disk is", async () => {
  const { local, deps } = make_browser();
  const set = local.area.set;
  const store = create_register_store({ ...deps, local: () => ({ ...local.area, set: async (items: Record<string, unknown>) => (await new Promise((resolve) => setTimeout(resolve, 20)), set.call(local.area, items)) }) as RegisterArea });
  await store.write("a", [step("page.back")], NORMAL);
  const writing = store.write("a", [step("tab.next")], NORMAL);
  assert.deepEqual(await store.read_macro("a", false), { steps: [step("tab.next")], from_addon: false });
  await writing;
});

test("a failed write does not stop the writes after it", async () => {
  const { store } = make_browser();
  const failed = store.write("M", [step("x")], NORMAL).then(() => store.write("M", charwise("text"), NORMAL));
  await assert.rejects(failed, /holds a macro/);
  await store.write("b", charwise("after"), NORMAL);
  assert.deepEqual(await store.read("b", false), charwise("after"));
});

test("a stored value of the wrong shape reads as empty", async () => {
  const { store, local } = make_browser();
  local.values.set(`${REGISTER_STORAGE_PREFIX}a`, { not: "a value" });
  local.values.set(`${REGISTER_STORAGE_PREFIX}b`, [{ no_id: true }]);
  assert.equal(await store.read("a", false), undefined);
  assert.equal(await store.read("b", false), undefined);
});

test("the list shows the unnamed, named and search registers in order, a macro as its step count, and the clipboard last", async () => {
  const { store, clipboard } = make_browser();
  await store.write("b", charwise("two\n  lines"), NORMAL);
  await store.write("a", [step("x"), step("y")], NORMAL);
  await store.write('"', charwise("u".repeat(60)), NORMAL);
  await store.write("/", charwise("needle"), NORMAL);
  clipboard.text = "clip";
  assert.deepEqual(await store.items(false), [
    { name: '"', description: `${"u".repeat(39)}…` },
    { name: "a", description: "2 steps" },
    { name: "b", description: "two lines" },
    { name: "/", description: "needle" },
    { name: "+", description: "clip" },
  ]);
  assert.equal(describe_value([step("x")]), "1 step");
});

test("a register message uses the sender tab's privacy, and only a tab may send one", async () => {
  const { store } = make_browser();
  await answer_register_request(store, { type: "register_write", name: "a", text: "private" }, WEB_PRIVATE, OWN_BASE);
  assert.equal(await answer_register_request(store, { type: "register_read", name: "a" }, WEB, OWN_BASE), undefined);
  assert.deepEqual(await answer_register_request(store, { type: "register_read", name: "a" }, WEB_PRIVATE, OWN_BASE), charwise("private"));
  assert.equal(await answer_register_request(store, { type: "register_read", name: "a" }, {}, OWN_BASE), undefined);
  assert.deepEqual(await answer_register_request(store, { type: "register_write", name: "$", text: "x" }, WEB, OWN_BASE), { ok: false, message: "No register named $" });
  assert.deepEqual(await answer_register_request(store, { type: "register_write", name: "a", text: 5 as never }, WEB, OWN_BASE), { ok: false, message: "A register write needs text" });
});

test("a private write that lands while the window check runs survives the cleanup", async () => {
  const { store, session } = make_browser();
  let release!: () => void;
  const check_started = new Promise<void>((started) => {
    const cleanup = store.clear_private_without_window(async () => {
      started();
      await new Promise<void>((resume) => (release = resume));
      return false;
    });
    void cleanup.then(() => undefined);
  });
  await check_started;
  const write = store.write("p", charwise("from a new window"), PRIVATE);
  release();
  await write;
  await store.clear_private_without_window(async () => true);
  assert.deepEqual(await store.read("p", true), charwise("from a new window"));
  assert.ok(session.values.size > 0);
});

test("the cleanup runs at start and after each window closes, and a failure only warns", async () => {
  const { store } = make_browser();
  await store.write("p", charwise("private"), PRIVATE);
  let listener: (() => void) | undefined;
  let windows = [{ incognito: true }];
  const warnings: unknown[][] = [];
  const original_warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  try {
    wire_private_cleanup([store], { onRemoved: { addListener: (fn) => void (listener = fn) }, getAll: async () => windows });
    await new Promise((resume) => setTimeout(resume, 0));
    assert.deepEqual(await store.read("p", true), charwise("private"));
    windows = [{ incognito: false }];
    listener!();
    await new Promise((resume) => setTimeout(resume, 0));
    assert.equal(await store.read("p", true), undefined);
    windows = undefined as never;
    listener!();
    await new Promise((resume) => setTimeout(resume, 0));
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = original_warn;
  }
});

// Text from another add-on's page: memory hides the disk value.
const ADDON_PRIVATE = { ...ADDON, is_private: true };
const on_disk = ({ local }: ReturnType<typeof make_browser>) => Object.fromEntries(local.values);

test("a name from another add-on's page wins in every normal window and leaves the disk value, and no private window sees it or fills it", async () => {
  const browser = make_browser();
  const other_window = create_register_store(browser.deps);
  await browser.store.write("a", charwise("disk"), NORMAL);
  await browser.store.write("a", charwise("private"), PRIVATE);
  await browser.store.yank("a", charwise("entry"), ADDON);
  for (const store of [browser.store, other_window]) {
    assert.deepEqual(await store.read("a", false), charwise("entry"));
    assert.deepEqual(await store.read("A", false), charwise("entry"));
    assert.equal((await store.items(false)).find((row) => row.name === "a")?.description, "entry");
  }
  assert.deepEqual(on_disk(browser), { [`${REGISTER_STORAGE_PREFIX}a`]: charwise("disk") });
  assert.deepEqual(await other_window.read("a", true), charwise("private"));
  await other_window.yank("a", charwise("private entry"), ADDON_PRIVATE);
  assert.deepEqual([await browser.store.read("a", true), await browser.store.read("a", false)], [charwise("private entry"), charwise("entry")]);
  await browser.store.clear_private_without_window(async () => false);
  assert.deepEqual([await browser.store.read("a", true), await browser.store.read("a", false)], [undefined, charwise("entry")], "the last private window takes its own value along and not this one");
});

test("the unnamed register takes nothing from another add-on's page, in a private window either", async () => {
  const browser = make_browser();
  await browser.store.yank("", charwise("web"), NORMAL);
  for (const origin of [ADDON, ADDON_PRIVATE]) {
    await browser.store.yank("", charwise("entry"), origin);
    await browser.store.yank("b", charwise("entry"), origin);
    await assert.rejects(browser.store.write('"', charwise("entry"), origin), /unnamed register keeps no text/);
  }
  assert.deepEqual(await browser.store.read('"', false), charwise("web"));
  assert.equal(await browser.store.read('"', true), undefined);
});

test("a write from a web page drops the value in memory and goes to disk", async () => {
  const browser = make_browser();
  for (const name of ["a", "/", "/:direction"]) {
    await browser.store.write(name, charwise("entry"), ADDON);
    await browser.store.write(name, charwise("web"), NORMAL);
    assert.deepEqual(await browser.store.read(name, false), charwise("web"), name);
    assert.deepEqual(browser.local.values.get(REGISTER_STORAGE_PREFIX + name), charwise("web"), name);
  }
  assert.equal(browser.session.values.size, 0);
});

test("an append from another add-on's page copies the disk text to memory, and a later append from a web page joins it there", async () => {
  const browser = make_browser();
  await browser.store.write("a", charwise("disk"), NORMAL);
  await browser.store.yank("A", charwise(" entry"), ADDON);
  assert.deepEqual(await browser.store.read("a", false), charwise("disk entry"));
  await browser.store.write("A", charwise(" web"), NORMAL);
  assert.deepEqual(await browser.store.read("a", false), charwise("disk entry web"));
  assert.deepEqual(on_disk(browser), { [`${REGISTER_STORAGE_PREFIX}a`]: charwise("disk") });
  await assert.rejects(browser.store.write("A", [step("tab.next")], NORMAL), /holds text/);
});

test("of a yank on a web page and one on another add-on's page at once, the last one sent wins, and the add-on's text is never on disk", async () => {
  for (const addon_last of [true, false]) {
    const browser = make_browser();
    const yanks = [() => browser.store.yank("a", charwise("entry"), ADDON), () => browser.store.yank("a", charwise("web"), NORMAL)];
    await Promise.all((addon_last ? yanks.reverse() : yanks).map((yank) => yank()));
    assert.deepEqual(await browser.store.read("a", false), charwise(addon_last ? "entry" : "web"));
    assert.deepEqual(browser.local.values.get(`${REGISTER_STORAGE_PREFIX}a`), charwise("web"));
    assert.equal(browser.session.values.has(`${REGISTER_MEMORY_STORAGE_PREFIX}a`), addon_last);
  }
});

test("a read while a web page's write replaces the memory value never answers the old disk value", async () => {
  const browser = make_browser();
  await browser.store.write("a", charwise("old"), NORMAL);
  await browser.store.yank("a", charwise("entry"), ADDON);
  const { local, session } = browser;
  // The read's own two steps surround the whole write, whichever it asks first.
  let between: (() => Promise<void>) | undefined;
  const interleaved = (area: RegisterArea): RegisterArea => ({
    ...area,
    get: async (keys?: string | string[] | null) => {
      const answer = await area.get(keys);
      const write = between;
      between = undefined;
      await write?.();
      return answer;
    },
  }) as RegisterArea;
  const reader = create_register_store({ ...browser.deps, local: () => interleaved(local.area), session: () => interleaved(session.area) });
  await reader.kind_migrated();
  between = () => browser.store.write("a", charwise("web"), NORMAL);
  assert.notDeepEqual(await reader.read("a", false), charwise("old"));
});

test("the value in memory survives a background restart, and the disk value is back once Firefox dropped the session", async () => {
  const browser = make_browser();
  await browser.store.write("a", charwise("disk"), NORMAL);
  await browser.store.yank("a", charwise("entry"), ADDON);
  assert.deepEqual(await create_register_store(browser.deps).read("a", false), charwise("entry"));
  browser.session.values.clear();
  assert.deepEqual(await create_register_store(browser.deps).read("a", false), charwise("disk"));
});

test("a macro in memory hides a text on disk for a play and for the macro list, and says where it came from", async () => {
  const browser = make_browser();
  await browser.store.write("a", charwise("disk"), NORMAL);
  await browser.store.write("b", [step("tab.prev")], NORMAL);
  await browser.store.write("a", [step("tab.next")], ADDON);
  assert.deepEqual(await browser.store.read_macro("a", false), { steps: [step("tab.next")], from_addon: true });
  assert.deepEqual(await browser.store.read_macro("b", false), { steps: [step("tab.prev")], from_addon: false });
  assert.deepEqual((await browser.store.macro_items(false)).map((row) => row.name), ["a", "b"]);
  await browser.store.yank("b", charwise("entry"), ADDON);
  assert.equal(await browser.store.read_macro("b", false), undefined);
});

// The kind of a text register: whole lines or a run of characters.
const lines = (text: string) => ({ text, linewise: true });

test("a register keeps its kind, so a run of characters that ends in a line break stays one", async () => {
  const { store } = make_browser();
  await answer_register_request(store, { type: "register_yank", name: "a", text: "ab\n", linewise: false }, WEB, OWN_BASE);
  assert.deepEqual(await answer_register_request(store, { type: "register_read", name: "a" }, WEB, OWN_BASE), charwise("ab\n"));
  await answer_register_request(store, { type: "register_yank", name: "b", text: "ab", linewise: true }, WEB, OWN_BASE);
  assert.deepEqual(await store.read("b", false), lines("ab"));
  assert.deepEqual(await store.read('"', false), lines("ab"));
  await answer_register_request(store, { type: "register_write", name: "c", text: "x", linewise: "yes" as never }, WEB, OWN_BASE);
  assert.deepEqual(await store.read("c", false), charwise("x"), "only a true flag marks whole lines");
});

test("a block width goes through a yank and a read, an append keeps it, and the clipboard sees the text alone", async () => {
  const { store, clipboard } = make_browser();
  await answer_register_request(store, { type: "register_yank", name: "a", text: "ab\nef", linewise: false, block: 2 }, WEB, OWN_BASE);
  const block = { text: "ab\nef", linewise: false, block: 2 };
  assert.deepEqual(await answer_register_request(store, { type: "register_read", name: "a" }, WEB, OWN_BASE), block);
  assert.deepEqual(await store.read('"', false), block, "the unnamed register takes it too");
  await answer_register_request(store, { type: "register_yank", name: "A", text: "x", linewise: false, block: 1 }, WEB, OWN_BASE);
  assert.deepEqual(await store.read("a", false), { text: "ab\nef\nx", linewise: false, block: 2 });
  await store.write("A", lines("w"), NORMAL);
  assert.deepEqual(await store.read("a", false), lines("ab\nef\nx\nw"), "whole lines make it plain lines");
  await answer_register_request(store, { type: "register_yank", name: "+", text: "ab\nef", linewise: false, block: 2, written: true }, WEB, OWN_BASE);
  assert.equal(clipboard.text, "", "a sender that wrote the clipboard leaves it alone");
  await store.write("+", block, NORMAL);
  assert.equal(clipboard.text, "ab\nef");
  assert.deepEqual(await store.read("+", false), block, "the clipboard still holds the text it wrote, so the block comes back");
  clipboard.text = "ab\nef\n";
  assert.deepEqual(await store.read("+", false), lines("ab\nef"), "another program's text has no kind but its line break");
});

test("a block width that is no width, or on whole lines, is dropped, and a stored value without one still reads", async () => {
  const { store, local } = make_browser();
  for (const block of [0, -1, 1.5, "2", Number.NaN] as never[]) {
    await answer_register_request(store, { type: "register_yank", name: "a", text: "ab", linewise: false, block }, WEB, OWN_BASE);
    assert.deepEqual(await store.read("a", false), charwise("ab"));
  }
  await answer_register_request(store, { type: "register_yank", name: "a", text: "ab", linewise: true, block: 2 }, WEB, OWN_BASE);
  assert.deepEqual(await store.read("a", false), lines("ab"));
  local.values.set(`${REGISTER_STORAGE_PREFIX}b`, { text: "old", linewise: false });
  assert.deepEqual(await store.read("b", false), charwise("old"));
  local.values.set(`${REGISTER_STORAGE_PREFIX}c`, { text: "bad", linewise: false, block: "wide" });
  assert.equal(await store.read("c", false), undefined);
});

test("an append joins text as vim does: whole lines on either side make whole lines", async () => {
  const cases: [RegisterText, RegisterText, RegisterText][] = [
    [charwise("a"), charwise("b"), charwise("ab")],
    [lines("a"), charwise("b"), lines("a\nb")],
    [charwise("a"), lines("b"), lines("a\nb")],
    [lines("a"), lines("b"), lines("a\nb")],
  ];
  for (const [before, added, joined] of cases) {
    const { store } = make_browser();
    await store.write("a", before, NORMAL);
    await store.write("A", added, NORMAL);
    assert.deepEqual(await store.read("a", false), joined);
  }
});

test("the clipboard has no kind, so text that ends in a line break reads as whole lines", async () => {
  const { store, clipboard } = make_browser();
  clipboard.text = "one\n";
  assert.deepEqual(await store.read("+", false), lines("one"));
  await store.write("+", lines("two"), NORMAL);
  assert.equal(clipboard.text, "two\n");
  await store.write("+", charwise("three"), NORMAL);
  assert.equal(clipboard.text, "three");
});

// Text as versions before the register kind stored it, in every home a register has.
function browser_with_old_text() {
  const browser = make_browser();
  browser.local.values.set(`${REGISTER_STORAGE_PREFIX}a`, "line\n");
  browser.local.values.set(`${REGISTER_STORAGE_PREFIX}b`, "chars");
  browser.local.values.set(`${REGISTER_STORAGE_PREFIX}/`, "needle");
  browser.local.values.set(`${REGISTER_STORAGE_PREFIX}m`, [step("tab.next")]);
  browser.local.values.set(`${REGISTER_STORAGE_PREFIX}x`, 7);
  browser.local.values.set(`${REGISTER_STORAGE_PREFIX}y`, { text: "half" });
  browser.local.values.set("desertfox_unrelated", "kept\n");
  browser.session.values.set(UNNAMED_REGISTER_STORAGE_KEY, "two\nlines\n");
  browser.session.values.set(`${REGISTER_MEMORY_STORAGE_PREFIX}c`, "entry");
  browser.session.values.set(`${REGISTER_PRIVATE_STORAGE_PREFIX}"`, "private\n");
  browser.session.values.set(`${REGISTER_PRIVATE_STORAGE_PREFIX}p`, "private");
  return browser;
}

test("the start migration gives every old text its kind, in each area, and leaves macros and other values alone", async () => {
  const browser = browser_with_old_text();
  await browser.store.kind_migrated();
  assert.deepEqual(Object.fromEntries(browser.local.values), {
    [`${REGISTER_STORAGE_PREFIX}a`]: lines("line"),
    [`${REGISTER_STORAGE_PREFIX}b`]: charwise("chars"),
    [`${REGISTER_STORAGE_PREFIX}/`]: charwise("needle"),
    [`${REGISTER_STORAGE_PREFIX}m`]: [step("tab.next")],
    [`${REGISTER_STORAGE_PREFIX}x`]: 7,
    [`${REGISTER_STORAGE_PREFIX}y`]: { text: "half" },
    desertfox_unrelated: "kept\n",
  });
  assert.deepEqual(Object.fromEntries(browser.session.values), {
    [UNNAMED_REGISTER_STORAGE_KEY]: lines("two\nlines"),
    [`${REGISTER_MEMORY_STORAGE_PREFIX}c`]: charwise("entry"),
    [`${REGISTER_PRIVATE_STORAGE_PREFIX}"`]: lines("private"),
    [`${REGISTER_PRIVATE_STORAGE_PREFIX}p`]: charwise("private"),
  });
  assert.equal(await browser.store.read("x", false), undefined, "a value of neither shape still reads as empty");
  assert.equal(await browser.store.read("y", false), undefined);
  assert.deepEqual(await browser.store.read_macro("m", false), { steps: [step("tab.next")], from_addon: false });
});

test("the migration runs once per start, and a rerun or a later start writes nothing", async () => {
  const browser = browser_with_old_text();
  let sets = 0;
  const counted = (area: RegisterArea): RegisterArea => ({ ...area, set: async (items: Record<string, unknown>) => void ((sets += 1), await area.set(items)) }) as RegisterArea;
  const deps = { ...browser.deps, local: () => counted(browser.local.area), session: () => counted(browser.session.area) };
  const store = create_register_store(deps);
  await Promise.all([store.kind_migrated(), store.kind_migrated(), store.read("a", false)]);
  assert.equal(sets, 4, "one write per home that holds old text");
  const migrated = [Object.fromEntries(browser.local.values), Object.fromEntries(browser.session.values)];
  await create_register_store(deps).kind_migrated();
  assert.equal(sets, 4);
  assert.deepEqual([Object.fromEntries(browser.local.values), Object.fromEntries(browser.session.values)], migrated);
});

test("a read or write sent before the migration ends waits for it, and the write is never rewritten", async () => {
  const browser = browser_with_old_text();
  const [read_a, read_unnamed, read_private] = [browser.store.read("a", false), browser.store.read('"', false), browser.store.read('"', true)];
  const yank = browser.store.yank("b", lines("new\n"), NORMAL);
  const append = browser.store.write("A", charwise("more"), NORMAL);
  assert.deepEqual([await read_a, await read_unnamed, await read_private], [lines("line"), lines("two\nlines"), lines("private")]);
  await Promise.all([yank, append]);
  await browser.store.kind_migrated();
  assert.deepEqual(await browser.store.read("b", false), lines("new\n"));
  assert.deepEqual(await browser.store.read('"', false), lines("new\n"));
  assert.deepEqual(await browser.store.read("a", false), lines("line\nmore"));
});

test("old text in the session area is gone after a restart, and a private window's old text clears with its last window", async () => {
  const browser = browser_with_old_text();
  await browser.store.kind_migrated();
  assert.deepEqual(await browser.store.read("p", true), charwise("private"));
  await browser.store.clear_private_without_window(async () => false);
  assert.equal(await browser.store.read("p", true), undefined);
  browser.session.values.clear();
  const restarted = create_register_store(browser.deps);
  assert.equal(await restarted.read('"', false), undefined);
  assert.equal(await restarted.read("c", false), undefined);
  assert.deepEqual(await restarted.read("a", false), lines("line"));
});

test("a refused migration refuses the calls that waited on it, leaves the other homes migrated and tries again on the next call", async () => {
  const browser = browser_with_old_text();
  let refusals_left = 1;
  const refusing = { ...browser.local.area, set: async (items: Record<string, unknown>) => (refusals_left-- > 0 ? Promise.reject(new Error("quota")) : browser.local.area.set(items)) } as unknown as RegisterArea;
  const store = create_register_store({ ...browser.deps, local: () => refusing });
  const waiting = [store.write("A", charwise("more"), NORMAL), store.read("b", false), store.yank("", charwise("new yank"), NORMAL)];
  for (const call of waiting) await assert.rejects(call, /could not take their new shape.*quota/);
  assert.equal(browser.local.values.get(`${REGISTER_STORAGE_PREFIX}a`), "line\n", "the refused append left the old text");
  assert.deepEqual(browser.session.values.get(UNNAMED_REGISTER_STORAGE_KEY), lines("two\nlines"), "a local refusal still migrates the session area");
  await store.write("A", charwise("more"), NORMAL);
  assert.deepEqual(await store.read("a", false), lines("line\nmore"), "the next append joined the old text");
  assert.deepEqual(await store.read("b", false), charwise("chars"));
});

test("a register message answers a refused migration as a failed write or an empty read, and a command sees the refusal", async () => {
  const browser = browser_with_old_text();
  let refuse = true;
  const refusing = { ...browser.local.area, set: async (items: Record<string, unknown>) => (refuse ? Promise.reject(new Error("quota")) : browser.local.area.set(items)) } as unknown as RegisterArea;
  const store = create_register_store({ ...browser.deps, local: () => refusing });
  const warnings: unknown[][] = [];
  const original_warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  try {
    const answer = await answer_register_request(store, { type: "register_yank", name: "A", text: "x" }, WEB, OWN_BASE);
    assert.equal(answer?.ok, false);
    assert.match((answer as { message: string }).message, /Try again/);
    assert.equal(await answer_register_request(store, { type: "register_read", name: "a" }, WEB, OWN_BASE), undefined);
    await assert.rejects(store.items(false), (error: Error) => error.constructor.name === "RuntimeRefusal");
  } finally {
    console.warn = original_warn;
  }
  refuse = false;
  assert.deepEqual(await store.read("a", false), lines("line"));
});

// The unnamed register of one add-on: its own panels, popups and tab pages read and fill it, and nothing else does.
const VAULT = { ...ADDON, addon: "moz-extension://vault" };
const NOTES = { ...ADDON, addon: "moz-extension://notes" };
const VAULT_PRIVATE = { ...VAULT, is_private: true };
const VAULT_SENDER = { url: "moz-extension://vault/popup.html", frameId: -44, tab: { url: WEB.url, incognito: false } };
const NOTES_SENDER = { url: "moz-extension://notes/", frameId: -45, tab: { url: WEB.url, incognito: false } };

test("a yank in an add-on fills only its own unnamed register: another add-on, a web page and the clipboard see nothing, and nothing goes to disk", async () => {
  const browser = make_browser();
  await browser.store.yank('"', charwise("web"), NORMAL);
  await browser.store.yank('"', charwise("secret"), VAULT);
  assert.deepEqual(await answer_register_request(browser.store, { type: "register_read", name: '"' }, VAULT_SENDER, OWN_BASE), charwise("secret"));
  assert.deepEqual(await answer_register_request(browser.store, { type: "register_read", name: '"' }, NOTES_SENDER, OWN_BASE), charwise("web"), "another add-on gets the shared register");
  assert.deepEqual(await answer_register_request(browser.store, { type: "register_read", name: '"' }, WEB, OWN_BASE), charwise("web"));
  assert.deepEqual(await browser.store.read('"', false), charwise("web"));
  assert.deepEqual((await browser.store.items(false)).find((row) => row.name === '"')?.description, "web");
  assert.equal(JSON.stringify([...browser.local.values]).includes("secret"), false, "not on disk");
  assert.equal(browser.clipboard.text, "");
  await browser.store.yank('"', charwise("notes text"), NOTES);
  assert.deepEqual([await browser.store.read('"', false, "moz-extension://vault"), await browser.store.read('"', false, "moz-extension://notes")], [charwise("secret"), charwise("notes text")], "two add-ons stay apart");
});

test("the newest yank wins in an add-on: a yank anywhere else empties every add-on's own text, and a later add-on yank is read first", async () => {
  const browser = make_browser();
  await browser.store.yank('"', charwise("v1"), VAULT);
  await browser.store.yank('"', charwise("n1"), NOTES);
  await browser.store.yank('"', charwise("web"), NORMAL);
  assert.deepEqual(browser.session.values.get(ADDON_UNNAMED_REGISTERS_STORAGE_KEY), {});
  for (const addon of ["moz-extension://vault", "moz-extension://notes"]) assert.deepEqual(await browser.store.read('"', false, addon), charwise("web"), addon);
  await browser.store.yank('"', charwise("v2"), VAULT);
  assert.deepEqual([await browser.store.read('"', false, "moz-extension://vault"), await browser.store.read('"', false)], [charwise("v2"), charwise("web")]);
  await browser.store.write('"', charwise("written"), NORMAL);
  assert.deepEqual(await browser.store.read('"', false, "moz-extension://vault"), charwise("written"), "a plain write is a yank elsewhere too");
  await browser.store.yank('"', charwise("v3"), VAULT);
  await browser.store.yank("a", charwise("named web"), NORMAL);
  assert.deepEqual(await browser.store.read('"', false, "moz-extension://vault"), charwise("named web"), "a named yank on a web page also sets the unnamed register");
  await browser.store.yank("b", charwise("named addon"), VAULT);
  assert.deepEqual(await browser.store.read("b", false), charwise("named addon"), "a named register still works as before");
});

test("a delete or yank of an add-on with a name keeps the name apart: `\"ayy` fills a and the add-on's own unnamed register", async () => {
  const browser = make_browser();
  await browser.store.yank("a", charwise("both"), VAULT);
  assert.deepEqual([await browser.store.read("a", false), await browser.store.read('"', false, "moz-extension://vault"), await browser.store.read('"', false)], [charwise("both"), charwise("both"), undefined]);
  await browser.store.yank("_", charwise("hole"), VAULT);
  assert.deepEqual(await browser.store.read('"', false, "moz-extension://vault"), charwise("both"), "the black hole changes nothing");
});

test("private and normal windows never mix their add-on registers, and the private ones go with the last private window", async () => {
  const browser = make_browser();
  await browser.store.yank('"', charwise("normal text"), VAULT);
  await browser.store.yank('"', charwise("private text"), VAULT_PRIVATE);
  assert.deepEqual([await browser.store.read('"', false, "moz-extension://vault"), await browser.store.read('"', true, "moz-extension://vault")], [charwise("normal text"), charwise("private text")]);
  await browser.store.yank('"', charwise("private web"), PRIVATE);
  assert.deepEqual([await browser.store.read('"', false, "moz-extension://vault"), await browser.store.read('"', true, "moz-extension://vault")], [charwise("normal text"), charwise("private web")], "a private web yank empties only the private map");
  await browser.store.yank('"', charwise("private text 2"), VAULT_PRIVATE);
  await browser.store.yank('"', charwise("normal web"), NORMAL);
  assert.deepEqual(await browser.store.read('"', true, "moz-extension://vault"), charwise("private text 2"), "a normal web yank leaves the private map alone");
  assert.equal(JSON.stringify([...browser.local.values]).includes("private"), false);
  await browser.store.clear_private_without_window(async () => true);
  assert.deepEqual(await browser.store.read('"', true, "moz-extension://vault"), charwise("private text 2"), "a private window is still open");
  await browser.store.clear_private_without_window(async () => false);
  assert.equal(browser.session.values.has(ADDON_UNNAMED_REGISTERS_PRIVATE_STORAGE_KEY), false);
  assert.deepEqual([await browser.store.read('"', true, "moz-extension://vault"), await browser.store.read('"', false, "moz-extension://vault")], [undefined, charwise("normal web")]);
});

test("a private surface message reads and fills the private map by its tab, through the register message", async () => {
  const { store } = make_browser();
  const sender = { ...VAULT_SENDER, tab: { url: WEB.url, incognito: true } };
  await answer_register_request(store, { type: "register_yank", name: '"', text: "private yank" }, sender, OWN_BASE);
  assert.deepEqual(await answer_register_request(store, { type: "register_read", name: '"' }, sender, OWN_BASE), charwise("private yank"));
  assert.equal(await answer_register_request(store, { type: "register_read", name: '"' }, VAULT_SENDER, OWN_BASE), undefined, "the normal window of the same add-on");
});

test("a plain write from an add-on's page is refused as before, with or without a register of its own, and a bad stored map reads as empty", async () => {
  const browser = make_browser();
  await assert.rejects(browser.store.write('"', charwise("x"), ADDON), /unnamed register keeps no text/);
  await assert.rejects(browser.store.write('"', charwise("editor text"), VAULT), /unnamed register keeps no text/, "the external editor's refused text still goes to the clipboard, even from an add-on that has a register");
  browser.session.values.set(ADDON_UNNAMED_REGISTERS_STORAGE_KEY, ["bad"]);
  await browser.store.yank('"', charwise("web"), NORMAL);
  browser.session.values.set(ADDON_UNNAMED_REGISTERS_STORAGE_KEY, { "moz-extension://vault": { text: 5 }, __proto__: null, "moz-extension://toString": "x" });
  assert.deepEqual(await browser.store.read('"', false, "moz-extension://vault"), charwise("web"));
  assert.deepEqual(await browser.store.read('"', false, "toString"), charwise("web"));
  browser.session.values.set(ADDON_UNNAMED_REGISTERS_STORAGE_KEY, "bad");
  await browser.store.yank('"', charwise("fresh"), VAULT);
  assert.deepEqual(await browser.store.read('"', false, "moz-extension://vault"), charwise("fresh"));
});

test("yanks of two add-ons and a web page sent together all land, and the last one sent is what each reads", async () => {
  const browser = make_browser();
  const last_web = browser.store.yank('"', charwise("web"), NORMAL);
  await Promise.all([browser.store.yank('"', charwise("v"), VAULT), browser.store.yank('"', charwise("n"), NOTES), last_web]);
  assert.deepEqual([await browser.store.read('"', false, "moz-extension://vault"), await browser.store.read('"', false, "moz-extension://notes")], [charwise("v"), charwise("n")]);
  const [during] = await Promise.all([browser.store.read('"', false, "moz-extension://vault"), browser.store.yank('"', charwise("web 2"), NORMAL)]);
  assert.ok([charwise("v"), charwise("web 2")].some((value) => JSON.stringify(value) === JSON.stringify(during)), "a read gives the old or the new yank, never a mix or nothing");
  assert.deepEqual(await browser.store.read('"', false, "moz-extension://vault"), charwise("web 2"));
});

test("at the cap of add-ons the one that yanked longest ago loses its register, and a yank again moves an add-on to the newest", async () => {
  const browser = make_browser();
  for (let index = 0; index < 33; index++) await browser.store.yank('"', charwise(`t${index}`), { ...ADDON, addon: `moz-extension://a${index}` });
  assert.equal(await browser.store.read('"', false, "moz-extension://a0"), undefined);
  assert.deepEqual(await browser.store.read('"', false, "moz-extension://a1"), charwise("t1"));
  await browser.store.yank('"', charwise("again"), { ...ADDON, addon: "moz-extension://a1" });
  await browser.store.yank('"', charwise("new"), { ...ADDON, addon: "moz-extension://a33" });
  assert.deepEqual([await browser.store.read('"', false, "moz-extension://a1"), await browser.store.read('"', false, "moz-extension://a2")], [charwise("again"), undefined]);
});

test("a storage write that fails leaves the add-on's old text and the next yank still works", async () => {
  const browser = make_browser();
  await browser.store.yank('"', charwise("old"), VAULT);
  const set = browser.session.area.set;
  browser.session.area.set = async () => {
    throw new Error("quota");
  };
  await assert.rejects(browser.store.yank('"', charwise("lost"), VAULT), /quota/);
  browser.session.area.set = set;
  assert.deepEqual(await browser.store.read('"', false, "moz-extension://vault"), charwise("old"));
  await browser.store.yank('"', charwise("new"), VAULT);
  assert.deepEqual(await browser.store.read('"', false, "moz-extension://vault"), charwise("new"));
});
