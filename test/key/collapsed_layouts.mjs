// Tab layouts with collapsed groups for the key pieces of J, K and dd (p32_tab_groups, p54_browser_module_commands), measured against Firefox's own switch.
// A layout is tokens in strip order: x a plain tab, p pinned, h hidden, @ the tab the keys come from, [ ... ]c a collapsed group and [ ... ]o an open one.
// ^x inside a group is the tab selected when the group collapses, mx one multi-selected then. Firefox's `advanceSelectedTab` is the oracle: its results on each layout are the rows of `docs/firefox-behavior.md`.

export const LAYOUTS = {
  ahead: "x @ x [ x x x ]c x x",
  remembered: "x @ x [ x ^x x ]c x",
  pinned_wrap: "p p x @ x [ x x ]c x",
  hidden: "x h @ x h [ x x ]c x",
  current_inside: "x [ x @ x ]c x x",
  both_ends: "[ x x ]c x @ x [ x x ]c [ x ]c",
  between_target: "x @ [ x x ]c x x x",
  group_first_current_last: "[ x x ]c x x @",
  just_before: "x @ [ x x ]c x",
  just_after: "x [ x x ]c @ x",
};

// The layouts a key piece walks. `keys` are the key texts a case presses, each from a fresh layout.
export const SWITCH_KEYS = ["J", "4J", "K", "3K"];

const BUILD = (W, spec) => `(async () => {
  const w = ${W};
  const gb = w.gBrowser;
  const cur = gb.selectedTab;
  const tokens = ${JSON.stringify(spec)}.split(/\\s+/).filter(Boolean);
  const nodes = [];
  let group = null;
  for (const token of tokens) {
    if (token === "[") { group = { members: [] }; continue; }
    if (token.startsWith("]")) { group.collapsed = token === "]c"; nodes.push(group); group = null; continue; }
    (group ? group.members : nodes).push(token);
  }
  let at = gb.tabs.indexOf(cur);
  let seen_cur = false;
  const make = (token) => {
    if (token === "@") { seen_cur = true; return { tab: cur, token }; }
    const flags = token.replace(/^[\\^m]/, "");
    const tab = gb.addTrustedTab("about:blank", seen_cur ? {} : { tabIndex: at++ });
    return { tab, token, flags };
  };
  const made = [];
  for (const node of nodes) {
    if (typeof node === "string") made.push({ ...make(node) });
    else made.push({ group: node, members: node.members.map(make) });
  }
  for (const item of made) {
    if (item.group) continue;
    if (item.flags === "p") gb.pinTab(item.tab);
    if (item.flags === "h") gb.hideTab(item.tab);
  }
  const groups = [];
  for (const item of made) {
    if (!item.group) continue;
    groups.push({ el: gb.addTabGroup(item.members.map((m) => m.tab), { label: "g", insertBefore: item.members[0].tab }), item });
  }
  for (const { el, item } of groups) {
    if (!item.group.collapsed) continue;
    const marked = item.members.find((m) => m.token.startsWith("^"));
    const multi = item.members.find((m) => m.token.startsWith("m"));
    if (marked) gb.selectedTab = marked.tab;
    if (multi) { gb.selectedTab = cur; gb.addToMultiSelectedTabs(multi.tab); }
    el.collapsed = true;
  }
  gb.selectedTab = cur;
  await new Promise((r) => w.setTimeout(r, 150));
  return true;
})()`;

// Firefox's own switch from the current tab: `steps` presses of advanceSelectedTab, and the index it lands on. The selection goes back to where it began.
const WALK = (W, direction, steps) => `(async () => {
  const gb = ${W}.gBrowser;
  const start = gb.selectedTab;
  for (let n = 0; n < ${steps}; n++) gb.tabContainer.advanceSelectedTab(${direction}, true);
  const at = gb.tabContainer.selectedIndex;
  gb.selectedTab = start;
  return at;
})()`;

// `chrome` runs code in the browser window's chrome. `keep` is the tab the keys come from: the layout is built around it, and every tab but the first and this one goes away before each build.
export function collapsed_layout_steps({ chrome, W, press_keys, focus_page, poll_until, expect, sleep }) {
  const selected_index = () => chrome(`(async () => ${W}.gBrowser.tabContainer.selectedIndex)()`);
  const tab_count = () => chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
  const layout_text = () =>
    chrome(`(async () => { const gb = ${W}.gBrowser; const cur = gb.selectedTab; return gb.tabs.map((t, i) => (t === cur ? "@" : "") + i + ":" + (t.pinned ? "p" : "") + (t.hidden ? "h" : "") + (t.group ? (t.group.collapsed ? "C" : "O") : "")).join(" "); })()`);

  // Marks the first tab and the current one, the two that stay.
  async function keep_current() {
    await chrome(`(async () => { const gb = ${W}.gBrowser; Services.desertfox_layout_home = gb.tabs[0]; Services.desertfox_layout_cur = gb.selectedTab; })()`);
    expect(await chrome(`(async () => Services.desertfox_layout_home !== Services.desertfox_layout_cur)()`), "the keys come from the first tab, which the layouts need as a stop of its own");
  }
  async function strip_to_current() {
    await chrome(`(async () => {
      const gb = ${W}.gBrowser;
      const cur = Services.desertfox_layout_cur;
      const home = Services.desertfox_layout_home;
      gb.selectedTab = home;
      for (const t of [...gb.tabs]) { if (t.pinned) gb.unpinTab(t); if (t.hidden) gb.showTab(t); if (t.group) gb.ungroupTab(t); }
      for (const t of [...gb.tabs]) if (t !== cur && t !== home) gb.removeTab(t);
      if (gb.tabs.indexOf(home) !== 0) gb.moveTabTo(home, { tabIndex: 0 });
      gb.selectedTab = cur;
      await new Promise((r) => ${W}.setTimeout(r, 100));
    })()`);
  }
  // Back to the first tab alone, groups, hidden and pinned tabs undone.
  const leave = () =>
    chrome(`(async () => {
      const gb = ${W}.gBrowser;
      const home = gb.tabs[0];
      gb.selectedTab = home;
      for (const t of [...gb.tabs]) { if (t.pinned) gb.unpinTab(t); if (t.hidden) gb.showTab(t); if (t.group) gb.ungroupTab(t); }
      for (const t of [...gb.tabs].slice(1)) gb.removeTab(t);
      delete Services.desertfox_layout_home; delete Services.desertfox_layout_cur; delete Services.desertfox_layout_expect;
    })()`);
  const forget = () => chrome(`(async () => { delete Services.desertfox_layout_home; delete Services.desertfox_layout_cur; delete Services.desertfox_layout_expect; })()`);

  // Builds `spec` fresh, presses `keys` and expects the tab Firefox's own switch reaches with the same number of presses: one switch, landing there.
  async function switches_like_firefox(surface, spec, keys, watch_switches, switch_count) {
    await strip_to_current();
    await chrome(BUILD(W, spec));
    const start = await selected_index();
    const layout = await layout_text();
    const count = parseInt(keys) || 1;
    const target = await chrome(WALK(W, keys.endsWith("J") ? 1 : -1, count));
    expect(await selected_index() === start, `${surface} ${keys}: the oracle left the selection on tab ${await selected_index()}`);
    await focus_page();
    await watch_switches();
    await press_keys(keys);
    if (target !== start) await poll_until(`${surface} ${keys} on ${layout} to switch the tab`, async () => (await switch_count()) >= 1, { timeout_ms: 4000 });
    await sleep(400);
    const got = await selected_index();
    expect(got === target, `${surface} ${keys} on ${layout}: landed on tab ${got}, Firefox's own switch lands on tab ${target}`);
    expect((await switch_count()) <= 1, `${surface} ${keys} on ${layout}: switched ${await switch_count()} times, not once`);
  }

  // Builds `spec`, presses a close key and expects the focus on the stop Firefox's own switch reaches from the closing tab, in `direction` (1 after, -1 before).
  async function closes_to_stop(surface, spec, keys, direction) {
    await strip_to_current();
    await chrome(BUILD(W, spec));
    const layout = await layout_text();
    const before = await tab_count();
    await chrome(`(async () => {
      const gb = ${W}.gBrowser;
      const start = gb.selectedTab;
      gb.tabContainer.advanceSelectedTab(${direction}, true);
      Services.desertfox_layout_expect = gb.selectedTab;
      gb.selectedTab = start;
    })()`);
    expect(await chrome(`(async () => Services.desertfox_layout_expect !== ${W}.gBrowser.selectedTab)()`), `${surface} ${keys} on ${layout}: no stop to land on`);
    await focus_page();
    await press_keys(keys);
    await poll_until(`${surface} ${keys} on ${layout} to close the tab`, async () => (await tab_count()) === before - 1, { timeout_ms: 4000 });
    await sleep(300);
    const landed = await chrome(`(async () => ${W}.gBrowser.selectedTab === Services.desertfox_layout_expect)()`);
    expect(landed, `${surface} ${keys} on ${layout}: the focus went to tab ${await selected_index()}, not the stop outside the collapsed group`);
  }

  return { keep_current, strip_to_current, leave, forget, switches_like_firefox, closes_to_stop };
}
