import assert from "node:assert/strict";
import { test } from "node:test";
import { answer_register_request, create_register_store, describe_value } from "../../src/background/register_store.ts";
import { wire_private_cleanup } from "../../src/background/store_turns.ts";
import type { RegisterArea } from "../../src/background/register_store.ts";
import { REGISTER_MEMORY_STORAGE_PREFIX, REGISTER_PRIVATE_STORAGE_PREFIX, REGISTER_STORAGE_PREFIX, UNNAMED_REGISTER_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import type { BoundInvocation } from "../../src/shared/invocation.ts";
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
  await store.write("a", "hello", NORMAL);
  assert.equal(await store.read("a", false), "hello");
  assert.equal(await store.read("b", false), undefined);
  assert.deepEqual([...local.values.keys()], [`${REGISTER_STORAGE_PREFIX}a`]);
});

test("an uppercase name appends to the lowercase register and reads it", async () => {
  const { store } = make_browser();
  await store.write("A", "one", NORMAL);
  await store.write("A", " two", NORMAL);
  assert.equal(await store.read("a", false), "one two");
  assert.equal(await store.read("A", false), "one two");
});

test("steps append to steps, and text and steps do not mix", async () => {
  const { store } = make_browser();
  await store.write("m", [step("scroll.top")], NORMAL);
  await store.write("M", [step("tab.next")], NORMAL);
  assert.deepEqual(await store.read("m", false), [step("scroll.top"), step("tab.next")]);
  await assert.rejects(store.write("M", "text", NORMAL), /holds a macro, so text cannot join it/);
  await store.write("t", "text", NORMAL);
  await assert.rejects(store.write("T", [step("tab.next")], NORMAL), /holds text, so steps cannot join it/);
  assert.equal(await store.read("t", false), "text");
});

test("the black hole keeps nothing and reads as nothing", async () => {
  const { store, local } = make_browser();
  await store.write("_", "gone", NORMAL);
  assert.equal(await store.read("_", false), undefined);
  assert.equal(local.values.size, 0);
});

test("the plus register reads and writes the system clipboard and stores nothing", async () => {
  const { store, local, session, clipboard } = make_browser();
  await store.write("+", "from a register", NORMAL);
  assert.equal(clipboard.text, "from a register");
  clipboard.text = "typed elsewhere";
  assert.equal(await store.read("+", false), "typed elsewhere");
  await store.write("+", "private text", PRIVATE);
  assert.equal(clipboard.text, "private text");
  assert.equal(local.values.size + session.values.size, 0);
  await assert.rejects(store.write("+", [step("tab.next")], NORMAL), /text only/);
});

test("a clipboard the browser refuses fails the read and leaves the list without a plus row", async () => {
  const { store, clipboard } = make_browser();
  await store.write("a", "x", NORMAL);
  clipboard.fail = true;
  await assert.rejects(store.read("+", false), /denied/);
  assert.deepEqual(await store.items(false), [{ name: "a", description: "x" }]);
});

test("the search registers store like a named one, on disk", async () => {
  const { store, local } = make_browser();
  await store.write("/", "needle", NORMAL);
  await store.write("/:direction", "back", NORMAL);
  assert.equal(await store.read("/", false), "needle");
  assert.equal(await store.read("/:direction", false), "back");
  assert.deepEqual([...local.values.keys()].sort(), [`${REGISTER_STORAGE_PREFIX}/`, `${REGISTER_STORAGE_PREFIX}/:direction`]);
});

test("the unnamed register lives in memory only: never on disk, gone with the session, and a web write or yank keeps it", async () => {
  const browser = make_browser();
  await browser.store.write('"', "written", NORMAL);
  await browser.store.yank("a", "yanked", NORMAL);
  assert.equal(await browser.store.read('"', false), "yanked");
  assert.deepEqual([...browser.local.values.keys()], [`${REGISTER_STORAGE_PREFIX}a`]);
  assert.equal(browser.session.values.get(UNNAMED_REGISTER_STORAGE_KEY), "yanked");
  assert.equal(await create_register_store(browser.deps).read('"', false), "yanked", "a background that restarts alone keeps it");
  assert.deepEqual((await browser.store.items(false)).map((row) => row.name), ['"', "a"]);
  browser.session.values.clear();
  assert.equal(await create_register_store(browser.deps).read('"', false), undefined, "a restart of Firefox drops it");
  assert.equal(await create_register_store(browser.deps).read("a", false), "yanked");
});

test("a web write that drops another register's memory value leaves the unnamed value", async () => {
  const browser = make_browser();
  await browser.store.yank("a", "entry", ADDON);
  await browser.store.yank("", "web", NORMAL);
  await browser.store.write("a", "web a", NORMAL);
  assert.equal(await browser.store.read('"', false), "web");
  assert.equal(await browser.store.read("a", false), "web a");
});

test("a yank and a write that race leave the unnamed register with the last one sent", async () => {
  const browser = make_browser();
  await Promise.all([browser.store.yank("a", "first", NORMAL), browser.store.write('"', "second", NORMAL), browser.store.write("a", "third", NORMAL)]);
  assert.equal(await browser.store.read('"', false), "second");
  assert.equal(await browser.store.read("a", false), "third");
});

test("the start-time removal drops the old disk yank, is safe to repeat, and an early yank keeps its value", async () => {
  const browser = make_browser();
  browser.local.values.set(`${REGISTER_STORAGE_PREFIX}"`, "old yank");
  browser.local.values.set(`${REGISTER_STORAGE_PREFIX}a`, "named");
  assert.equal(await browser.store.read('"', false), undefined, "the old disk value is never read");
  await Promise.all([browser.store.yank("", "early", NORMAL), browser.store.drop_unnamed_from_disk(), browser.store.drop_unnamed_from_disk()]);
  await browser.store.drop_unnamed_from_disk();
  assert.equal(await browser.store.read('"', false), "early");
  assert.deepEqual([...browser.local.values.keys()], [`${REGISTER_STORAGE_PREFIX}a`]);
});

test("a private yank leaves the normal unnamed register alone", async () => {
  const browser = make_browser();
  await browser.store.yank("", "normal", NORMAL);
  await browser.store.yank("", "private", PRIVATE);
  assert.equal(await browser.store.read('"', false), "normal");
  assert.equal(await browser.store.read('"', true), "private");
  assert.equal(browser.session.values.get(`${REGISTER_PRIVATE_STORAGE_PREFIX}"`), "private");
});

test("a name that is not a register refuses on read and write", async () => {
  const { store } = make_browser();
  for (const name of ["", "ab", "1", "@", "-", "//"]) {
    await assert.rejects(store.read(name, false), /No register named/);
    await assert.rejects(store.write(name, "x", NORMAL), /No register named/);
  }
});

test("a private window keeps its registers apart from the normal ones, in the session area", async () => {
  const { store, local, session } = make_browser();
  await store.write("a", "normal", NORMAL);
  await store.write("a", "private", PRIVATE);
  assert.equal(await store.read("a", false), "normal");
  assert.equal(await store.read("a", true), "private");
  assert.deepEqual([...local.values.keys()], [`${REGISTER_STORAGE_PREFIX}a`]);
  assert.deepEqual([...session.values.keys()], [`${REGISTER_PRIVATE_STORAGE_PREFIX}a`]);
  await store.write("b", "only normal", NORMAL);
  assert.equal(await store.read("b", true), undefined);
  assert.deepEqual(await store.items(true), [{ name: "a", description: "private" }]);
});

test("closing the last private window drops the private registers and keeps the normal ones", async () => {
  const { store, session } = make_browser();
  session.values.set("desertfox_last_repeat_private", [step("tab.next")]);
  await store.write("a", "normal", NORMAL);
  await store.write("p", "private", PRIVATE);
  let private_windows = 2;
  const has_private_window = async () => private_windows > 0;
  private_windows = 1;
  await store.clear_private_without_window(has_private_window);
  assert.equal(await store.read("p", true), "private");
  private_windows = 0;
  await store.clear_private_without_window(has_private_window);
  assert.equal(await store.read("p", true), undefined);
  assert.equal(await store.read("a", false), "normal");
  assert.deepEqual([...session.values.keys()], ["desertfox_last_repeat_private"]);
});

test("a store built later over the same storage sees what an earlier one wrote", async () => {
  const first = make_browser();
  await first.store.write("a", "kept", NORMAL);
  const second = create_register_store(first.deps);
  assert.equal(await second.read("a", false), "kept");
  await second.write("A", " more", NORMAL);
  assert.equal(await first.store.read("a", false), "kept more");
});

test("appends from two tabs at once both land", async () => {
  const { store } = make_browser();
  await Promise.all(["1", "2", "3", "4"].map((text) => store.write("A", text, NORMAL)));
  assert.equal((await store.read("a", false) as string).length, 4);
});

test("a failed write does not stop the writes after it", async () => {
  const { store } = make_browser();
  const failed = store.write("M", [step("x")], NORMAL).then(() => store.write("M", "text", NORMAL));
  await assert.rejects(failed, /holds a macro/);
  await store.write("b", "after", NORMAL);
  assert.equal(await store.read("b", false), "after");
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
  await store.write("b", "two\n  lines", NORMAL);
  await store.write("a", [step("x"), step("y")], NORMAL);
  await store.write('"', "u".repeat(60), NORMAL);
  await store.write("/", "needle", NORMAL);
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
  assert.equal(await answer_register_request(store, { type: "register_read", name: "a" }, WEB_PRIVATE, OWN_BASE), "private");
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
  const write = store.write("p", "from a new window", PRIVATE);
  release();
  await write;
  await store.clear_private_without_window(async () => true);
  assert.equal(await store.read("p", true), "from a new window");
  assert.ok(session.values.size > 0);
});

test("the cleanup runs at start and after each window closes, and a failure only warns", async () => {
  const { store } = make_browser();
  await store.write("p", "private", PRIVATE);
  let listener: (() => void) | undefined;
  let windows = [{ incognito: true }];
  const warnings: unknown[][] = [];
  const original_warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  try {
    wire_private_cleanup([store], { onRemoved: { addListener: (fn) => void (listener = fn) }, getAll: async () => windows });
    await new Promise((resume) => setTimeout(resume, 0));
    assert.equal(await store.read("p", true), "private");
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
  await browser.store.write("a", "disk", NORMAL);
  await browser.store.write("a", "private", PRIVATE);
  await browser.store.yank("a", "entry", ADDON);
  for (const store of [browser.store, other_window]) {
    assert.equal(await store.read("a", false), "entry");
    assert.equal(await store.read("A", false), "entry");
    assert.equal((await store.items(false)).find((row) => row.name === "a")?.description, "entry");
  }
  assert.deepEqual(on_disk(browser), { [`${REGISTER_STORAGE_PREFIX}a`]: "disk" });
  assert.equal(await other_window.read("a", true), "private");
  await other_window.yank("a", "private entry", ADDON_PRIVATE);
  assert.deepEqual([await browser.store.read("a", true), await browser.store.read("a", false)], ["private entry", "entry"]);
  await browser.store.clear_private_without_window(async () => false);
  assert.deepEqual([await browser.store.read("a", true), await browser.store.read("a", false)], [undefined, "entry"], "the last private window takes its own value along and not this one");
});

test("the unnamed register takes nothing from another add-on's page, in a private window either", async () => {
  const browser = make_browser();
  await browser.store.yank("", "web", NORMAL);
  for (const origin of [ADDON, ADDON_PRIVATE]) {
    await browser.store.yank("", "entry", origin);
    await browser.store.yank("b", "entry", origin);
    await assert.rejects(browser.store.write('"', "entry", origin), /unnamed register keeps no text/);
  }
  assert.equal(await browser.store.read('"', false), "web");
  assert.equal(await browser.store.read('"', true), undefined);
});

test("a write from a web page drops the value in memory and goes to disk", async () => {
  const browser = make_browser();
  for (const name of ["a", "/", "/:direction"]) {
    await browser.store.write(name, "entry", ADDON);
    await browser.store.write(name, "web", NORMAL);
    assert.equal(await browser.store.read(name, false), "web", name);
    assert.equal(browser.local.values.get(REGISTER_STORAGE_PREFIX + name), "web", name);
  }
  assert.equal(browser.session.values.size, 0);
});

test("an append from another add-on's page copies the disk text to memory, and a later append from a web page joins it there", async () => {
  const browser = make_browser();
  await browser.store.write("a", "disk", NORMAL);
  await browser.store.yank("A", " entry", ADDON);
  assert.equal(await browser.store.read("a", false), "disk entry");
  await browser.store.write("A", " web", NORMAL);
  assert.equal(await browser.store.read("a", false), "disk entry web");
  assert.deepEqual(on_disk(browser), { [`${REGISTER_STORAGE_PREFIX}a`]: "disk" });
  await assert.rejects(browser.store.write("A", [step("tab.next")], NORMAL), /holds text/);
});

test("of a yank on a web page and one on another add-on's page at once, the last one sent wins, and the add-on's text is never on disk", async () => {
  for (const addon_last of [true, false]) {
    const browser = make_browser();
    const yanks = [() => browser.store.yank("a", "entry", ADDON), () => browser.store.yank("a", "web", NORMAL)];
    await Promise.all((addon_last ? yanks.reverse() : yanks).map((yank) => yank()));
    assert.equal(await browser.store.read("a", false), addon_last ? "entry" : "web");
    assert.equal(browser.local.values.get(`${REGISTER_STORAGE_PREFIX}a`), "web");
    assert.equal(browser.session.values.has(`${REGISTER_MEMORY_STORAGE_PREFIX}a`), addon_last);
  }
});

test("a read while a web page's write replaces the memory value never answers the old disk value", async () => {
  const browser = make_browser();
  await browser.store.write("a", "old", NORMAL);
  await browser.store.yank("a", "entry", ADDON);
  const { local, session } = browser;
  // The read's own two steps surround the whole write, whichever it asks first.
  let between: (() => Promise<void>) | undefined = () => browser.store.write("a", "web", NORMAL);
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
  assert.notEqual(await reader.read("a", false), "old");
});

test("the value in memory survives a background restart, and the disk value is back once Firefox dropped the session", async () => {
  const browser = make_browser();
  await browser.store.write("a", "disk", NORMAL);
  await browser.store.yank("a", "entry", ADDON);
  assert.equal(await create_register_store(browser.deps).read("a", false), "entry");
  browser.session.values.clear();
  assert.equal(await create_register_store(browser.deps).read("a", false), "disk");
});

test("a macro in memory hides a text on disk for a play and for the macro list, and says where it came from", async () => {
  const browser = make_browser();
  await browser.store.write("a", "disk", NORMAL);
  await browser.store.write("b", [step("tab.prev")], NORMAL);
  await browser.store.write("a", [step("tab.next")], ADDON);
  assert.deepEqual(await browser.store.read_macro("a", false), { steps: [step("tab.next")], from_addon: true });
  assert.deepEqual(await browser.store.read_macro("b", false), { steps: [step("tab.prev")], from_addon: false });
  assert.deepEqual((await browser.store.macro_items(false)).map((row) => row.name), ["a", "b"]);
  await browser.store.yank("b", "entry", ADDON);
  assert.equal(await browser.store.read_macro("b", false), undefined);
});
