import assert from "node:assert/strict";
import { test } from "node:test";
import { close_tabs, move_tabs, reopen_in_container, reopen_tabs_in_container, set_muted, set_pinned } from "../../src/background/tab_actions.ts";
import type { TabActionDeps } from "../../src/background/tab_actions.ts";

function make_deps(refuse_group = false) {
  const log: string[] = [];
  const deps: TabActionDeps = {
    set_muted: async (ids, muted) => void log.push(`mute ${ids.join(",")} ${muted}`),
    set_pinned: async (ids, pinned) => void log.push(`pin ${ids.join(",")} ${pinned}`),
    move: async (ids, index) => void log.push(`move ${ids.join(",")} ${index}`),
    open_tab: async (open) => {
      log.push(`open ${open.url} ${open.index} ${open.cookie_store_id} ${open.pinned}${open.active === undefined ? "" : ` active=${open.active}`}`);
      return 100 + log.length;
    },
    join_group: async (id, group) => {
      if (refuse_group) throw new Error("Invalid tab ID");
      log.push(`join ${id} ${group}`);
    },
    remove: async (ids) => void log.push(`remove ${ids.join(",")}`),
  };
  return { deps, log };
}

test("mute, pin and move pass the whole list in one call", async () => {
  const { deps, log } = make_deps();
  await set_muted(deps, [1, 2, 3], true);
  await set_pinned(deps, [4, 5], false);
  await move_tabs(deps, [6, 7], 2);
  assert.deepEqual(log, ["mute 1,2,3 true", "pin 4,5 false", "move 6,7 2"]);
});

test("an empty list calls nothing", async () => {
  const { deps, log } = make_deps();
  await set_muted(deps, [], true);
  await set_pinned(deps, [], true);
  await move_tabs(deps, [], 0);
  assert.deepEqual(log, []);
});

test("reopen opens every tab where it was, then closes its old one", async () => {
  const { deps, log } = make_deps();
  const { reopened } = await reopen_in_container(
    deps,
    1,
    [
      { id: 10, index: 2, pinned: false, url: "https://a.test/" },
      { id: 11, index: 5, pinned: true, url: "https://b.test/" },
    ],
    "firefox-container-1",
  );
  assert.deepEqual(reopened, [10, 11]);
  assert.deepEqual(log, ["open https://a.test/ 2 firefox-container-1 false", "remove 10", "open https://b.test/ 5 firefox-container-1 true", "remove 11"]);
});

test("a tab with no address stays open", async () => {
  const { deps, log } = make_deps();
  const { reopened } = await reopen_in_container(
    deps,
    1,
    [
      { id: 10, index: 0, pinned: false, url: undefined },
      { id: 11, index: 1, pinned: false, url: "https://b.test/" },
    ],
    "c",
  );
  assert.deepEqual(reopened, [11]);
  assert.deepEqual(log, ["open https://b.test/ 1 c false", "remove 11"]);
});

test("nothing reopens and nothing closes when no tab has an address", async () => {
  const { deps, log } = make_deps();
  assert.deepEqual((await reopen_in_container(deps, 1, [{ id: 10, index: 0, pinned: false, url: undefined }], "c")).reopened, []);
  assert.deepEqual(log, []);
});

test("tabs given out of order reopen in tab bar order at their own places", async () => {
  const { deps, log } = make_deps();
  const { reopened } = await reopen_in_container(
    deps,
    1,
    [
      { id: 11, index: 5, pinned: false, url: "https://b.test/" },
      { id: 10, index: 2, pinned: false, url: "https://a.test/" },
    ],
    "c",
  );
  assert.deepEqual(reopened, [10, 11]);
  assert.deepEqual(log, ["open https://a.test/ 2 c false", "remove 10", "open https://b.test/ 5 c false", "remove 11"]);
});

test("a failed open stops the run and leaves no duplicate", async () => {
  const { deps, log } = make_deps();
  const failing: TabActionDeps = {
    ...deps,
    open_tab: async (open) => {
      if (open.url.startsWith("data:")) throw new Error("illegal url");
      return deps.open_tab(open);
    },
  };
  const tabs = [
    { id: 10, index: 0, pinned: false, url: "https://a.test/" },
    { id: 11, index: 1, pinned: false, url: "data:text/html,x" },
    { id: 12, index: 2, pinned: false, url: "https://c.test/" },
  ];
  await assert.rejects(reopen_in_container(failing, 1, tabs, "c"), /illegal url/);
  assert.deepEqual(log, ["open https://a.test/ 0 c false", "remove 10"]);
});

test("close_tabs closes each tab on its own, so a tab that closed already does not stop the rest", async () => {
  const closed: number[] = [];
  const deps = {
    remove: async ([id]: number[]) => {
      if (id === 2) throw new Error("Invalid tab ID");
      closed.push(id!);
    },
  };
  assert.equal(await close_tabs(deps, [1, 2, 3]), 2);
  assert.deepEqual(closed, [1, 3]);
});

test("many-tab reopen skips tabs already in the container and activates none of the new tabs", async () => {
  const { deps, log } = make_deps();
  const { reopened } = await reopen_tabs_in_container(
    deps,
    [
      { id: 12, index: 7, pinned: false, url: "https://c.test/", window_id: 1, cookie_store_id: "work" },
      { id: 11, index: 5, pinned: true, url: "https://b.test/", window_id: 1, cookie_store_id: undefined },
      { id: 10, index: 2, pinned: false, url: "https://a.test/", window_id: 2, cookie_store_id: "firefox-default" },
    ],
    "work",
  );
  assert.deepEqual(reopened, [10, 11]);
  assert.deepEqual(log, ["open https://a.test/ 2 work false active=false", "remove 10", "open https://b.test/ 5 work true active=false", "remove 11"]);
});

test("many-tab reopen skips a tab that fails and goes on, and every new tab opens inactive", async () => {
  const log: string[] = [];
  const deps: Pick<TabActionDeps, "open_tab" | "join_group" | "remove"> = {
    open_tab: async (open) => {
      if (open.url.startsWith("about:")) throw new Error("not allowed");
      log.push(`open ${open.url} active=${open.active}`);
      return 100;
    },
    join_group: async () => {},
    remove: async (ids) => void log.push(`remove ${ids.join(",")}`),
  };
  const { reopened } = await reopen_tabs_in_container(
    deps,
    [
      { id: 1, index: 0, pinned: false, url: "about:config", window_id: 1 },
      { id: 2, index: 1, pinned: false, url: undefined, window_id: 1 },
      { id: 3, index: 2, pinned: false, url: "https://b.test/", window_id: 1 },
      { id: 4, index: 3, pinned: false, url: "https://c.test/", window_id: 1 },
    ],
    "work",
  );
  assert.deepEqual(reopened, [3, 4]);
  assert.deepEqual(log, ["open https://b.test/ active=false", "remove 3", "open https://c.test/ active=false", "remove 4"]);
});

test("many-tab reopen skips a tab whose old copy fails to close and counts it as not moved", async () => {
  const { deps, log } = make_deps();
  const failing = { ...deps, remove: async (ids: number[]) => { if (ids[0] === 10) throw new Error("gone"); log.push(`remove ${ids.join(",")}`); } };
  const { reopened } = await reopen_tabs_in_container(failing, [{ id: 10, index: 0, pinned: false, url: "https://a.test/", window_id: 1 }, { id: 11, index: 1, pinned: false, url: "https://b.test/", window_id: 1 }], "work");
  assert.deepEqual(reopened, [11]);
});

import { group_tabs, set_group, ungroup_tabs } from "../../src/background/tab_actions.ts";
import type { GroupDeps, GroupTabInfo } from "../../src/background/tab_actions.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";

function make_group_deps(infos: GroupTabInfo[], group_windows: Record<number, number> = {}) {
  const log: string[] = [];
  const deps: GroupDeps = {
    tab_infos: async (ids) => infos.filter((info) => ids.includes(info.id)),
    group_window: async (group_id) => group_windows[group_id],
    group: async (ids, group_id) => {
      log.push(`group ${ids.join(",")} ${group_id ?? "new"}`);
      return group_id ?? 99;
    },
    ungroup: async (ids) => void log.push(`ungroup ${ids.join(",")}`),
    update_group: async (group_id, props) => void log.push(`update ${group_id} ${JSON.stringify(props)}`),
  };
  return { deps, log };
}
const info = (id: number, window_id: number, extra: Partial<GroupTabInfo> = {}): GroupTabInfo => ({ id, window_id, pinned: false, group_id: -1, ...extra });

test("group_tabs makes a new group, and names it when given a title", async () => {
  const { deps, log } = make_group_deps([info(1, 5), info(2, 5)]);
  assert.equal(await group_tabs(deps, [1, 2]), 99);
  assert.equal(await group_tabs(deps, [1], { title: "Work" }), 99);
  assert.deepEqual(log, ["group 1,2 new", "group 1 new", 'update 99 {"title":"Work"}']);
});

test("group_tabs joins an existing group of the same window and sets no title", async () => {
  const { deps, log } = make_group_deps([info(1, 5)], { 7: 5 });
  await group_tabs(deps, [1], { group_id: 7, title: "ignored" });
  assert.deepEqual(log, ["group 1 7"]);
});

test("group_tabs refuses a pinned tab, a list across windows, a group of another window and a gone group", async () => {
  const { deps, log } = make_group_deps([info(1, 5, { pinned: true }), info(2, 5), info(3, 6)], { 7: 6 });
  await assert.rejects(group_tabs(deps, [1, 2]), (error) => error instanceof RuntimeRefusal && /pinned/.test(error.message));
  await assert.rejects(group_tabs(deps, [2, 3]), (error) => error instanceof RuntimeRefusal && /different windows/.test(error.message));
  await assert.rejects(group_tabs(deps, [2], { group_id: 7 }), (error) => error instanceof RuntimeRefusal && /another window/.test(error.message));
  await assert.rejects(group_tabs(deps, [2], { group_id: 8 }), (error) => error instanceof RuntimeRefusal && /gone/.test(error.message));
  assert.deepEqual(log, []);
});

test("ungroup_tabs and set_group pass through, and an empty list ungroups nothing", async () => {
  const { deps, log } = make_group_deps([]);
  await ungroup_tabs(deps, [1, 2]);
  await ungroup_tabs(deps, []);
  await set_group(deps, 4, { collapsed: true });
  assert.deepEqual(log, ["ungroup 1,2", 'update 4 {"collapsed":true}']);
});

test("a reopened tab rejoins its group before the old tab closes, also a group's first and only tab", async () => {
  const { deps, log } = make_deps();
  const { reopened, group_lost } = await reopen_in_container(
    deps,
    1,
    [
      { id: 10, index: 2, pinned: false, url: "https://a.test/", group_id: 7 },
      { id: 11, index: 3, pinned: false, url: "https://b.test/", group_id: -1 },
    ],
    "c",
  );
  assert.deepEqual(reopened, [10, 11]);
  assert.deepEqual(group_lost, []);
  assert.deepEqual(log, ["open https://a.test/ 2 c false", "join 101 7", "remove 10", "open https://b.test/ 3 c false", "remove 11"]);
});

test("a refused rejoin still finishes the reopen and names the tab that lost its group", async () => {
  const { deps, log } = make_deps(true);
  const { reopened, group_lost } = await reopen_in_container(deps, 1, [{ id: 10, index: 2, pinned: false, url: "https://a.test/", group_id: 7 }], "c");
  assert.deepEqual(reopened, [10]);
  assert.deepEqual(group_lost, [10]);
  assert.deepEqual(log, ["open https://a.test/ 2 c false", "remove 10"]);
});

test("many-tab reopen takes a parent and the tab it opened, each in place and in order", async () => {
  const { deps, log } = make_deps();
  const { reopened } = await reopen_tabs_in_container(
    deps,
    [
      { id: 11, index: 3, pinned: false, url: "https://child.test/", window_id: 1, group_id: 7 },
      { id: 10, index: 2, pinned: false, url: "https://parent.test/", window_id: 1, group_id: 7 },
    ],
    "work",
  );
  assert.deepEqual(reopened, [10, 11]);
  assert.deepEqual(log, ["open https://parent.test/ 2 work false active=false", "join 101 7", "remove 10", "open https://child.test/ 3 work false active=false", "join 104 7", "remove 11"]);
});

test("many-tab reopen keeps a whole group and several groups, and counts the rejoins that failed", async () => {
  const { deps, log } = make_deps();
  const { reopened, group_lost } = await reopen_tabs_in_container(
    deps,
    [
      { id: 10, index: 0, pinned: false, url: "https://a.test/", window_id: 1, group_id: 7 },
      { id: 11, index: 1, pinned: false, url: "https://b.test/", window_id: 1, group_id: 7 },
      { id: 12, index: 2, pinned: false, url: "https://c.test/", window_id: 1, group_id: 8 },
    ],
    "work",
  );
  assert.deepEqual(reopened, [10, 11, 12]);
  assert.deepEqual(group_lost, []);
  assert.deepEqual(log.filter((line) => line.startsWith("join")), ["join 101 7", "join 104 7", "join 107 8"]);
  assert.deepEqual(log.indexOf("join 101 7") < log.indexOf("remove 10"), true);
  const refusing = make_deps(true);
  const lost = await reopen_tabs_in_container(refusing.deps, [{ id: 10, index: 0, pinned: false, url: "https://a.test/", window_id: 1, group_id: 7 }], "work");
  assert.deepEqual(lost, { reopened: [10], group_lost: [10] });
});
