import assert from "node:assert/strict";
import { test } from "node:test";
import { format_link_list, LIST_FORMATS } from "../../src/shared/copy/link_list.ts";
import type { ListedLink } from "../../src/shared/copy/link_list.ts";
import { parse_link_list, web_addresses_of } from "../../src/shared/copy/parse_link_list.ts";

const LINKS: ListedLink[] = [
  { url: "https://a.example/", text: "Alpha" },
  { url: "http://b.example/path?q=1&r=2#frag", text: "Beta: the (second) page" },
  { url: "https://c.example/a%20b", text: "Gamma - dash" },
];

test("parse_link_list reads back what format_link_list wrote, in each format that carries an address", () => {
  for (const format of ["markdown", "org"] as const) assert.deepEqual(parse_link_list(format_link_list(LINKS, format)), LINKS, format);
  assert.deepEqual(parse_link_list(format_link_list(LINKS, "plain")), LINKS.map(({ url }) => ({ url, text: "" })));
});

test("the escapes of format_link_list stay in the address, and a window break reads as nothing", () => {
  const tricky: ListedLink[] = [{ url: "https://d.example/f(x)", text: "Paren" }, { url: "https://e.example/a]b", text: "Bracket" }];
  assert.deepEqual(parse_link_list(format_link_list(tricky, "markdown")).map(({ url }) => url), ["https://d.example/f(x%29", "https://e.example/a]b"]);
  assert.deepEqual(parse_link_list(format_link_list(tricky, "org")).map(({ url }) => url), ["https://d.example/f(x)", "https://e.example/a%5Db"]);
  const two_windows = `${format_link_list(LINKS.slice(0, 1), "markdown")}\n\n${format_link_list(LINKS.slice(1), "markdown")}\r\n`;
  assert.deepEqual(parse_link_list(two_windows), LINKS);
});

test("an address that holds ]( round-trips in Markdown, beside an ordinary link", () => {
  const links: ListedLink[] = [{ url: "https://a.example/x](https://b.example/", text: "Tricky" }, { url: "https://c.example/", text: "Plain" }];
  assert.deepEqual(parse_link_list(format_link_list(links, "markdown")), links);
});

test("a title list gives no address", () => {
  assert.deepEqual(parse_link_list("Beta: the (second) page\nGamma - dash"), []);
  assert.deepEqual(web_addresses_of(parse_link_list(`Alpha\n${format_link_list(LINKS, "title")}`)), []);
  assert.ok(LIST_FORMATS.includes("title"));
});

test("web_addresses_of keeps http and https only, once each, in order", () => {
  const text = [
    "https://a.example/",
    "- [dup](https://a.example/)",
    "- [[http://b.example/][org]]",
    "javascript:alert(document.cookie)",
    "- [x](javascript:alert(1))",
    "data:text/html,<script>alert(1)</script>",
    "- [[file:///etc/passwd][f]]",
    "file:///etc/passwd",
    "about:config",
    "moz-extension://abc/page.html",
    "- [m](moz-extension://abc/page.html)",
    "view-source:https://a.example/",
    "ftp://c.example/",
    "http://",
    "HTTPS://D.EXAMPLE/X",
    "not a link at all",
  ].join("\n");
  assert.deepEqual(web_addresses_of(parse_link_list(text)), ["https://a.example/", "http://b.example/", "https://d.example/X"]);
});
