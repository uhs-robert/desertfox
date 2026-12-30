import assert from "node:assert/strict";
import { test } from "node:test";
import { is_other_addon_page, other_addon_origin_of, text_origin_of } from "../../src/background/text_origin.ts";
import { ADDON, NORMAL } from "../support/text_origins.ts";

const OWN = "moz-extension://own/";
const VAULT = "moz-extension://vault/list.html#/item/1";
const WEB = "https://example.org/";
const origin = (url: string, frameId: number | undefined, tab_url: string) => text_origin_of({ url, frameId, tab: { url: tab_url, incognito: false } }, OWN);

test("a page of another add-on counts, its blob: and its source too, and DesertFox's own pages and web pages do not", () => {
  for (const address of [VAULT, "MOZ-EXTENSION://vault/", "blob:moz-extension://vault/0b3c", "view-source:moz-extension://vault/list.html", "view-source:blob:moz-extension://vault/0b3c", "moz-extension://own.evil/", "moz-extension://ownership/"]) assert.equal(is_other_addon_page(address, OWN), true, address);
  for (const address of [undefined, "", "about:addons", WEB, `${WEB}?u=moz-extension://vault/`, "view-source:https://example.org/", "file:///tmp/moz-extension:", `${OWN}help.html`, `view-source:${OWN}help.html`]) assert.equal(is_other_addon_page(address, OWN), false, String(address));
});

const IN_VAULT = { ...ADDON, addon: "moz-extension://vault" };

test("the top frame counts by its own address, so a tab that moved on changes nothing", () => {
  assert.deepEqual(origin(VAULT, 0, VAULT), IN_VAULT);
  assert.deepEqual(origin(VAULT, 0, WEB), IN_VAULT);
  assert.deepEqual(origin(WEB, 0, VAULT), NORMAL);
});

test("a frame counts by its page too: the command line in it, and a web frame that can hold its text", () => {
  assert.deepEqual(origin(`${OWN}cmdline.html`, 5, VAULT), ADDON);
  assert.deepEqual(origin(WEB, 5, VAULT), ADDON);
  assert.deepEqual(origin("about:blank", 5, VAULT), ADDON);
  assert.deepEqual(origin(WEB, undefined, VAULT), ADDON, "a sender with no frame id");
  assert.deepEqual(origin(`${OWN}cmdline.html`, 5, WEB), NORMAL);
  assert.deepEqual(origin(VAULT, 5, WEB), IN_VAULT, "an add-on's frame in a web page");
});

test("a sender with no tab has no origin, and a private tab's stays private", () => {
  assert.equal(text_origin_of({ url: VAULT }, OWN), undefined);
  assert.deepEqual(text_origin_of({ url: VAULT, frameId: 0, tab: { url: VAULT, incognito: true } }, OWN), { is_private: true, from_addon: true, addon: "moz-extension://vault" });
});

test("a negative frame id is a panel or popup of another add-on, whatever its address and its tab say, and the tab record decides on private", () => {
  for (const url of [WEB, undefined, "about:blank", `${OWN}help.html`]) {
    for (const tab_url of [WEB, `${OWN}help.html`]) {
      assert.deepEqual(text_origin_of({ url, frameId: -44, tab: { url: tab_url, incognito: false } }, OWN), ADDON, `${url} ${tab_url}`);
      assert.deepEqual(text_origin_of({ url, frameId: -44, tab: { url: tab_url, incognito: true } }, OWN), { is_private: true, from_addon: true });
    }
  }
});

test("the add-on of a text is the origin of the sender's own address, for a surface, a tab page and a frame of an add-on, and never the tab's address", () => {
  assert.equal(other_addon_origin_of("MOZ-EXTENSION://Vault/list.html", OWN), "moz-extension://vault");
  assert.equal(other_addon_origin_of("blob:moz-extension://vault/0b3c", OWN), "moz-extension://vault");
  for (const address of [undefined, "", WEB, "about:blank", `${OWN}help.html`, `view-source:${OWN}help.html`, `${WEB}?u=moz-extension://vault/`]) assert.equal(other_addon_origin_of(address, OWN), undefined, String(address));
  const vault = { is_private: false, from_addon: true, addon: "moz-extension://vault" };
  assert.deepEqual(origin(VAULT, 0, WEB), vault);
  assert.deepEqual(text_origin_of({ url: "moz-extension://vault/", frameId: -44, tab: { url: WEB, incognito: true } }, OWN), { ...vault, is_private: true }, "a panel or popup, private by its tab");
  assert.deepEqual(origin(VAULT, 5, WEB), vault, "an add-on's frame in a web page");
  assert.deepEqual(origin(WEB, 5, VAULT), ADDON, "a web frame in an add-on's tab page is the add-on's text but has no register of its own");
  assert.deepEqual(origin(`${OWN}cmdline.html`, 5, VAULT), ADDON, "DesertFox's line over an add-on's page too");
  assert.deepEqual(text_origin_of({ url: WEB, frameId: -44, tab: { url: VAULT, incognito: false } }, OWN), ADDON, "a surface whose address is no add-on's names none");
  assert.deepEqual(text_origin_of({ url: OWN, frameId: -44, tab: { url: WEB, incognito: false } }, OWN), ADDON, "DesertFox's own popup has no register of its own");
});

test("the chatbot's page is a web page: its text follows its own address, whatever its negative frame id and its context tab say", () => {
  const chat = { url: WEB, frameId: -44, surface_kind: "chat" };
  for (const tab_url of [WEB, `${OWN}help.html`, "moz-extension://vault/list.html"]) {
    assert.deepEqual(text_origin_of({ ...chat, tab: { url: tab_url, incognito: false } }, OWN), { is_private: false, from_addon: false }, tab_url);
    assert.deepEqual(text_origin_of({ ...chat, tab: { url: tab_url, incognito: true } }, OWN), { is_private: true, from_addon: false });
  }
  assert.deepEqual(text_origin_of({ url: WEB, frameId: -44, surface_kind: "sidebar", tab: { url: WEB, incognito: false } }, OWN), ADDON, "a panel of another add-on is unchanged");
});
