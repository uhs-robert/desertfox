import assert from "node:assert/strict";
import { test } from "node:test";
import { create_keys_loader } from "../../src/cmdline/keys_loader.ts";
import { KEYS_PANEL_GLOBAL } from "../../src/cmdline/keys_panel_types.ts";

// A stand-in chunk whose panel can be open. `loads` says whether the next script tag loads or fails.
function setup(t: { after: (fn: () => void) => void }) {
  const state = { loads: true, tags: 0, shown: false, log: [] as string[] };
  const panel = {
    show_all_: () => void (state.log.push("all"), (state.shown = true)),
    follow_prefix_: () => {},
    close_: () => void (state.log.push("close"), (state.shown = false)),
    is_open_: () => state.shown,
    is_shown_: () => state.shown,
  };
  t.after(() => void delete (globalThis as Record<string, unknown>)[KEYS_PANEL_GLOBAL]);
  const doc = {
    head: {
      append: (tag: { onload: () => void; onerror: () => void }) => {
        state.tags++;
        if (!state.loads) return void queueMicrotask(tag.onerror);
        (globalThis as Record<string, unknown>)[KEYS_PANEL_GLOBAL] = () => panel;
        queueMicrotask(tag.onload);
      },
    },
    createElement: () => ({}),
  };
  const failures = { count: 0, loaded: 0 };
  const loader = create_keys_loader(doc as never, {} as never, (loaded) => void (loaded ? failures.loaded++ : failures.count++));
  return { state, loader, failures };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

test("once the chunk has loaded, the loader reports what the panel shows, not what was asked", async (t) => {
  const { state, loader } = setup(t);
  loader.show_all_();
  assert.equal(loader.is_open_(), true, "asked and still loading");
  await settled();
  assert.equal(loader.is_open_(), true, "the panel shows it");
  state.shown = false;
  assert.equal(loader.is_open_(), false, "the panel hid itself, as when a prefix replaced it");
});

test("a failed load says so, and the next ask loads again", async (t) => {
  const { state, loader, failures } = setup(t);
  state.loads = false;
  loader.show_all_();
  await settled();
  assert.deepEqual([failures.count, loader.is_open_(), state.log], [1, false, []]);
  state.loads = true;
  loader.show_all_();
  await settled();
  assert.deepEqual([state.tags, loader.is_open_(), state.log], [2, true, ["all"]]);
});

test("a second ask before the chunk loads closes the panel, so nothing is drawn after the load", async (t) => {
  const { state, loader } = setup(t);
  loader.show_all_();
  loader.close_();
  assert.equal(loader.is_open_(), false);
  await settled();
  assert.deepEqual([state.tags, state.log, loader.is_open_()], [1, [], false]);
});

test("a line that closes while the chunk loads draws nothing when it arrives", async (t) => {
  const { state, loader } = setup(t);
  loader.show_all_();
  loader.close_();
  loader.follow_prefix_(undefined);
  await settled();
  assert.deepEqual([state.log, state.shown], [[], false]);
});

test("while the chunk loads, a pending display is open but not shown", async (t) => {
  const { loader } = setup(t);
  loader.show_all_();
  assert.deepEqual([loader.is_open_(), loader.is_shown_()], [true, false]);
  await settled();
  assert.deepEqual([loader.is_open_(), loader.is_shown_()], [true, true]);
});

test("a load that works reports it, and a failed one does not", async (t) => {
  const { state, loader, failures } = setup(t);
  state.loads = false;
  loader.show_all_();
  await settled();
  assert.equal(failures.loaded, 0);
  state.loads = true;
  loader.show_all_();
  await settled();
  assert.equal(failures.loaded, 1);
});
