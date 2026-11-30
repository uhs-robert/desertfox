// The shipped reddit row's selectors run against stand-in feed markup: posts in articles, an ad post, later posts inside faceplate-batch, and a user page that mixes posts and comments.
import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "cheerio";
import { DEFAULT_SITE_ROWS } from "../src/background/default_site_rows.ts";

type Item_args = { selector: string; link: string };

const row = DEFAULT_SITE_ROWS.find((entry) => entry.name === "reddit")!.row;
const { selector, link } = (row.keymap!.item!.j as unknown as { args: Item_args }).args;

const post = (id: string, inner = "") => `<article><shreddit-post><a slot="full-post-link" id="${id}" href="#${id}">post ${id}</a>${inner}</shreddit-post></article>`;
const comment = (id: string) => `<article><shreddit-profile-comment><a id="link_${id}" href="/r/x/comments/1/comment/${id}/">a comment</a></shreddit-profile-comment></article>`;
const ad = '<shreddit-ad-post class="promotedlink"><a slot="full-post-link" id="ad" href="#ad">ad</a></shreddit-ad-post>';

// The id of the link the focus lands on in each item: the first match of the link selector inside it.
const landing_ids = (html: string) => {
  const page = load(html);
  return page(selector).toArray().map((item) => page(item).find(link).first().attr("id"));
};

test("the item selector walks the posts of a feed, skips the ad post and reaches the posts inside faceplate-batch", () => {
  const feed = `<shreddit-feed>${post("p0")}${post("p1")}${ad}${post("p2")}<faceplate-batch>${post("p3")}${post("p4")}</faceplate-batch></shreddit-feed>`;
  assert.deepEqual(landing_ids(feed), ["p0", "p1", "p2", "p3", "p4"]);
});

test("on a user page posts and comments are items, a comment lands on its permalink and a post keeps its full-post link", () => {
  const feed = `<shreddit-feed>${post("p0", '<a id="inner" href="/r/x/comments/1/comment/9/">reply</a>')}${comment("c0")}<faceplate-batch>${comment("c1")}${post("p1")}</faceplate-batch></shreddit-feed>`;
  assert.deepEqual(landing_ids(feed), ["p0", "link_c0", "link_c1", "p1"]);
});

test("a thread page with no shreddit-feed has no item, so j keeps its scroll", () => {
  assert.deepEqual(landing_ids('<shreddit-post><a slot="full-post-link" id="solo" href="#solo">the thread</a></shreddit-post>'), []);
});

test("G goes to the last post and gg stays the plain scroll to the top", () => {
  const item = row.keymap!.item! as unknown as Record<string, { args: { direction: string; selector: string } } | undefined>;
  assert.deepEqual([item["G"]!.args.direction, item["G"]!.args.selector], ["last", selector]);
  assert.equal(item["gg"], undefined);
});
