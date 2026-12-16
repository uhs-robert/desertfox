// The shipped old_reddit row's selectors run against stand-in thread markup shaped like old reddit's own template (reddit-archive/reddit: printable.html, comment.html): `div.thing.comment` holds `div.entry` (tagline with `a.expand`, body, buttons with `a.bylink`) and a sibling `div.child` with the replies.
import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "cheerio";
import { matches_pattern } from "../src/shared/match_pattern.ts";
import { DEFAULT_SITE_ROWS } from "../src/background/default_site_rows.ts";

type Item_args = { selector: string; link: string; extent: string };

const rows = DEFAULT_SITE_ROWS.filter((entry) => entry.name === "old_reddit");
const row = rows[0]!.row;
const item = row.keymap!.item! as unknown as Record<string, { id: string; args: Item_args & { action?: string; target?: string } } | undefined>;
const { selector, link, extent } = item.j!.args;

const comment = (id: string, replies = "", collapsed = false) =>
  `<div class="thing id-t1_${id} comment ${collapsed ? "collapsed" : "noncollapsed"}" id="thing_t1_${id}">`
  + `<div class="midcol"><div class="arrow up"></div><div class="arrow down"></div></div>`
  + `<div class="entry unvoted"><p class="tagline"><a href="javascript:void(0)" class="expand" id="exp_${id}">[${collapsed ? "+" : "-"}]</a><a class="author" href="/user/u">u</a></p>`
  + `<div class="usertext">text ${id}</div><ul class="flat-list buttons"><li><a class="bylink" id="link_${id}" href="/r/x/comments/1/t/${id}/">permalink</a></li></ul></div>`
  + `<div class="child"><div class="sitetable">${replies}</div></div></div>`;
const thread = `<div class="thing link"><a class="title" id="post" href="#post">post</a></div>${comment("c0", comment("c1", comment("c2")) + comment("c3"))}${comment("c4", comment("c5"), true)}`;

test("the row sits on old.reddit.com thread pages only, and the other reddit rows keep their hosts", () => {
  assert.equal(rows.length, 1);
  const matches = (url: string) => matches_pattern(rows[0]!.row.site as string, url);
  assert.ok(matches("https://old.reddit.com/r/x/comments/1/title/"));
  assert.ok(!matches("https://old.reddit.com/r/x/"), "a listing page stays unchanged");
  assert.ok(!matches("https://www.reddit.com/r/x/comments/1/title/"));
});

test("the item selector takes every comment, replies included, and not the post", () => {
  const page = load(thread);
  assert.deepEqual(page(selector).toArray().map((node) => page(node).attr("id")), ["thing_t1_c0", "thing_t1_c1", "thing_t1_c2", "thing_t1_c3", "thing_t1_c4", "thing_t1_c5"]);
});

test("the extent is the comment's own entry, which holds none of its replies", () => {
  const page = load(thread);
  const c0 = page("#thing_t1_c0");
  assert.equal(extent, ":scope > .entry");
  const own = c0.children(".entry");
  assert.equal(own.length, 1);
  assert.equal(own.find(selector).length, 0);
});

test("Enter lands on the comment's own permalink, the first match in the item", () => {
  const page = load(thread);
  assert.equal(page("#thing_t1_c0").find(link).first().attr("id"), "link_c0");
});

test("Space and za press the comment's own a.expand, the first one in the item, also when the comment is collapsed", () => {
  for (const key of ["<Space>", "za"]) {
    const bound = item[key]!;
    assert.deepEqual([bound.id, bound.args.action, bound.args.target], ["page.item_action", "toggle", "a.expand"]);
  }
  const page = load(thread);
  assert.equal(page("#thing_t1_c0").find("a.expand").first().attr("id"), "exp_c0");
  assert.equal(page("#thing_t1_c4").find("a.expand").first().text(), "[+]");
});

test("the tree keys are not bound, and no target can reach a vote arrow", () => {
  for (const key of ["h", "l", "{", "}", "zc", "zo"]) assert.equal(item[key], undefined, key);
  assert.equal(load(thread)(".arrow").is("a.expand"), false);
});
