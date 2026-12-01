import assert from "node:assert/strict";
import { test } from "node:test";
import { enter_fullscreen, leave_fullscreen } from "../../src/content/media/fullscreen.ts";

type Fake = Record<string, any>;
const screen = { width: 1920, height: 1080 };
const small = { width: 1402, height: 516 };

// A video inside nested boxes of one size, like a site player. `fills_in` names the element whose fullscreen makes the video fill the screen.
function setup(fills_in: string, button?: { class_name: string; in_box: string }) {
  const requests: string[] = [];
  const stack: Fake[] = [];
  const doc: Fake = { addEventListener: () => undefined, removeEventListener: () => undefined, body: { id: "body", parentElement: null, parentNode: null }, documentElement: { id: "root" }, get fullscreenElement() { return stack.at(-1) ?? null; } };
  doc.body.ownerDocument = doc;
  const make = (id: string, parent: Fake | null): Fake => ({
    id,
    localName: id.startsWith("video") ? "video" : "div",
    ownerDocument: doc,
    parentElement: parent,
    parentNode: parent,
    children: [] as Fake[],
    getBoundingClientRect: () => small,
    getAttribute: (name: string) => (name === "class" ? "" : null),
    closest: () => null,
    contains(other: Fake) { for (let up = other; up; up = up.parentElement) if (up === this) return true; return false; },
    querySelectorAll(selector: string) {
      const all: Fake[] = this.children.flatMap((child: Fake) => [child, ...child.querySelectorAll("*")]);
      return selector === "video" ? all.filter((element) => element.localName === "video") : all;
    },
    async requestFullscreen() { requests.push(id); stack.push(this); },
  });
  const bg = make("bg", doc.body);
  const html5 = make("html5", bg);
  const player = make("player", html5);
  const video = make("video", player);
  bg.children.push(html5);
  html5.children.push(player);
  player.children.push(video);
  video.getBoundingClientRect = () => (stack.some((element) => element.id === fills_in) ? screen : small);
  if (button) {
    const found = button.in_box === "html5" ? html5 : bg;
    const click = make("button", found);
    click.getAttribute = (name: string) => (name === "class" ? button.class_name : null);
    click.click = () => stack.push(player);
    found.children.push(click);
  }
  Object.assign(globalThis, { document: Object.assign(doc, { exitFullscreen: async () => void stack.pop() }), innerWidth: screen.width, innerHeight: screen.height });
  return { video, requests, stack, html5 };
}

test("a fullscreen button inside the player box is clicked, and nothing else is requested", async () => {
  const { video, requests, stack } = setup("player", { class_name: "btn fullscreen-toggle", in_box: "html5" });
  await enter_fullscreen(video as unknown as Element);
  assert.deepEqual(requests, []);
  assert.equal(stack.at(-1)?.id, "player");
});

test("a match that is an svg icon inside a button clicks the button", async () => {
  const { video, requests, stack, html5 } = setup("player");
  const control = Object.assign(Object.create(null), { id: "control", parentElement: html5, click: () => stack.push(html5), getAttribute: () => "", contains: () => false });
  const icon: Fake = { id: "icon", ownerDocument: html5.ownerDocument, parentElement: control, getBoundingClientRect: () => small, getAttribute: (name: string) => (name === "class" ? "fullscreen-icon" : null), contains: () => false, closest: () => control, querySelectorAll: () => [] };
  html5.children.push(icon);
  await enter_fullscreen(video as unknown as Element);
  assert.deepEqual(requests, []);
  assert.equal(stack.at(-1)?.id, "html5");
});

test("an icon inside a link that wraps the player box is not clicked, and the box goes fullscreen", async () => {
  const { video, requests, stack, html5 } = setup("player");
  const clicks: string[] = [];
  const link = Object.assign(Object.create(null), { id: "link", parentElement: null, click: () => clicks.push("link"), getAttribute: () => "", contains: () => true });
  const icon: Fake = { id: "icon", ownerDocument: html5.ownerDocument, parentElement: html5, getBoundingClientRect: () => small, getAttribute: (name: string) => (name === "class" ? "fullscreen-icon" : null), contains: () => false, closest: () => link, querySelectorAll: () => [] };
  html5.children.push(icon);
  await enter_fullscreen(video as unknown as Element);
  assert.deepEqual(clicks, []);
  assert.equal(requests.length, 1);
  assert.equal(stack.at(-1)?.id, requests[0]);
});

test("a click that throws falls back to the request on the player that holds the button", async () => {
  const { video, requests } = setup("html5", { class_name: "fullscreen-toggle", in_box: "html5" });
  const button = (video as Fake).parentElement.parentElement.children.at(-1);
  button.click = () => {
    throw new Error("site handler");
  };
  await enter_fullscreen(video as unknown as Element);
  assert.deepEqual(requests, ["html5"]);
});

test("a fullscreen that starts anyway hides a refused fallback request", async () => {
  const { video, stack } = setup("bg");
  const box = (video as Fake).parentElement.parentElement.parentElement;
  box.requestFullscreen = async () => {
    stack.push(box);
    throw new TypeError("denied");
  };
  await enter_fullscreen(video as unknown as Element);
  assert.equal(stack.length, 1);
});

test("with no button the box goes fullscreen and nothing else is requested", async () => {
  const { video, requests } = setup("bg");
  await enter_fullscreen(video as unknown as Element);
  assert.deepEqual(requests, ["bg"]);
});

test("leaving exits every nested level", async () => {
  const { video, stack } = setup("html5");
  await enter_fullscreen(video as unknown as Element);
  stack.push(video);
  assert.equal(stack.length, 2);
  await leave_fullscreen();
  assert.equal(stack.length, 0);
});

// A tree of fake elements for the player search. `control` marks a button, link or role=button, `label` is the class text, and `shadow` children sit in a shadow root of their element. A click on a control puts the top element of its tree in fullscreen, as a site's handler does.
type Spec = { id: string; rect?: { width: number; height: number }; label?: string; control?: boolean; children?: Spec[]; shadow?: Spec[] };

function tree(...roots: Spec[]) {
  const requests: string[] = [];
  const clicks: string[] = [];
  const stack: Fake[] = [];
  const doc: Fake = { addEventListener: () => undefined, removeEventListener: () => undefined, documentElement: { id: "root" }, get fullscreenElement() { return stack.at(-1) ?? null; }, exitFullscreen: async () => void stack.pop() };
  const body: Fake = { id: "body", ownerDocument: doc, parentElement: null, parentNode: null, children: [] };
  doc.body = body;
  const nodes = new Map<string, Fake>();
  const descendants = (list: Fake[]): Fake[] => list.flatMap((child) => [child, ...descendants(child.children)]);
  const build = (spec: Spec, parent: Fake, shadow_host?: Fake): Fake => {
    const element: Fake = {
      id: spec.id,
      localName: spec.id.startsWith("video") ? "video" : "div",
      ownerDocument: doc,
      parentElement: shadow_host ? null : parent,
      parentNode: shadow_host ? { host: shadow_host } : parent,
      children: [] as Fake[],
      getBoundingClientRect: () => spec.rect ?? { width: 100, height: 100 },
      getAttribute: (name: string) => (name === "class" ? (spec.label ?? "") : null),
      closest(): Fake | null {
        for (let up: Fake | null = this; up && up !== body; up = up.parentElement) if (up.control) return up;
        return null;
      },
      control: spec.control,
      contains(other: Fake) {
        for (let up: Fake | null = other; up; up = up.parentElement) if (up === this) return true;
        return false;
      },
      querySelectorAll(selector: string) {
        const all = descendants(this.children);
        return selector === "video" ? all.filter((item) => item.localName === "video") : all;
      },
      click() {
        clicks.push(spec.id);
        let top: Fake = this;
        while (top.parentElement && top.parentElement !== body) top = top.parentElement;
        stack.push(top);
      },
      async requestFullscreen() {
        requests.push(spec.id);
        stack.push(this);
      },
    };
    nodes.set(spec.id, element);
    for (const child of spec.children ?? []) element.children.push(build(child, element));
    for (const child of spec.shadow ?? []) element.children.push(build(child, element, element));
    return element;
  };
  for (const root of roots) body.children.push(build(root, body));
  Object.assign(globalThis, { document: doc });
  return { node: (id: string) => nodes.get(id) as unknown as Element, fake: (id: string) => nodes.get(id) as Fake, requests, clicks, stack };
}

const wide = { width: 942, height: 530 };
const flat = { width: 942, height: 0 };

test("a video under a parent with no area gets the site's button from the player above it", async () => {
  const { node, requests, clicks } = tree({ id: "player", rect: wide, children: [{ id: "container", rect: flat, children: [{ id: "video", rect: wide }] }, { id: "bar", rect: { width: 942, height: 40 }, children: [{ id: "full", label: "ytp-fullscreen-button", control: true }] }] });
  await enter_fullscreen(node("video"));
  assert.deepEqual(clicks, ["full"]);
  assert.deepEqual(requests, []);
});

test("in the theater shape the player is wider than the video and its button is still clicked", async () => {
  const { node, requests, clicks } = tree({ id: "player", rect: { width: 1366, height: 600 }, children: [{ id: "container", rect: { width: 912, height: 513 }, children: [{ id: "video", rect: { width: 912, height: 513 } }] }, { id: "bar", rect: { width: 1366, height: 40 }, children: [{ id: "full", label: "fullscreen", control: true }] }] });
  await enter_fullscreen(node("video"));
  assert.deepEqual(clicks, ["full"]);
  assert.deepEqual(requests, []);
});

test("a second video under the shared parent stops the climb, so its button is not clicked", async () => {
  const { node, clicks, requests } = tree({ id: "shared", rect: wide, children: [{ id: "one", rect: wide, children: [{ id: "video_a", rect: wide }] }, { id: "two", rect: wide, children: [{ id: "video_b", rect: wide }] }, { id: "full", label: "fullscreen", control: true }] });
  await enter_fullscreen(node("video_a"));
  assert.deepEqual(clicks, []);
  assert.deepEqual(requests, ["one"]);
});

test("each of two videos takes the button inside its own player", async () => {
  const { node, clicks } = tree({ id: "shared", children: [{ id: "one", children: [{ id: "video_a" }, { id: "full_a", label: "fullscreen", control: true }] }, { id: "two", children: [{ id: "video_b" }, { id: "full_b", label: "fullscreen", control: true }] }] });
  await enter_fullscreen(node("video_b"));
  assert.deepEqual(clicks, ["full_b"]);
});

test("a control that wraps the player is no button, at any level of the climb", async () => {
  const { node, clicks, requests } = tree({ id: "outer", rect: wide, children: [{ id: "link", rect: wide, control: true, children: [{ id: "video", rect: wide }, { id: "icon", label: "fullscreen-icon" }] }] });
  await enter_fullscreen(node("video"));
  assert.deepEqual(clicks, []);
  assert.deepEqual(requests, ["outer"]);
});

test("with no button the box of the same size as the video goes fullscreen", async () => {
  const { node, clicks, requests } = tree({ id: "player", rect: wide, children: [{ id: "video", rect: wide }] });
  await enter_fullscreen(node("video"));
  assert.deepEqual(clicks, []);
  assert.deepEqual(requests, ["player"]);
});

test("a button of another widget outside every ancestor of the video is not clicked", async () => {
  const { node, clicks, requests } = tree({ id: "player", rect: wide, children: [{ id: "video", rect: wide }] }, { id: "gallery", children: [{ id: "gallery_full", label: "fullscreen", control: true }] });
  await enter_fullscreen(node("video"));
  assert.deepEqual(clicks, []);
  assert.deepEqual(requests, ["player"]);
});

test("a button in a shadow root beside the video is clicked", async () => {
  const { node, clicks, requests } = tree({ id: "host", rect: wide, shadow: [{ id: "video", rect: wide }, { id: "full", label: "fullscreen", control: true }] });
  await enter_fullscreen(node("video"));
  assert.deepEqual(clicks, ["full"]);
  assert.deepEqual(requests, []);
});

test("a button in the light tree around a shadow root player is clicked", async () => {
  const { node, clicks } = tree({ id: "player", rect: wide, children: [{ id: "host", rect: wide, shadow: [{ id: "video", rect: wide }] }, { id: "full", label: "fullscreen", control: true }] });
  await enter_fullscreen(node("video"));
  assert.deepEqual(clicks, ["full"]);
});

test("a click the site ignores leaves one box request, on the player and not on the video", async () => {
  const { node, fake, requests } = tree({ id: "player", rect: { width: 1366, height: 600 }, children: [{ id: "container", rect: flat, children: [{ id: "video", rect: wide }] }, { id: "full", label: "fullscreen", control: true }] });
  fake("full").click = () => undefined;
  await enter_fullscreen(node("video"));
  assert.deepEqual(requests, ["player"]);
});

test("a click that starts fullscreen is the only request, so a second one that Firefox would refuse is never made", async () => {
  const { node, requests, clicks } = tree({ id: "player", rect: wide, children: [{ id: "container", rect: flat, children: [{ id: "video", rect: wide }] }, { id: "full", label: "fullscreen", control: true }] });
  const refusing = async () => {
    requests.push("refused");
    throw new TypeError("Fullscreen request denied");
  };
  (node("player") as unknown as Fake).requestFullscreen = refusing;
  await enter_fullscreen(node("video"));
  assert.deepEqual(clicks, ["full"]);
  assert.deepEqual(requests, []);
});
