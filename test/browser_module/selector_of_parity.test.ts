// The two copies of src/content/lib/selector_of.ts in the browser module (chrome hints and the content hints frame script) must write the selector the web copy writes, for every element of a fixture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { selector_of } from "../../src/content/lib/selector_of.ts";

type Fake = { localName: string; id: string; classList: string[]; parentElement: Fake | null; parentNode: { children: Fake[] } | null; children: Fake[]; getRootNode(): Fake; querySelectorAll(selector: string): Fake[] };

function node(localName: string, options: { id?: string; classes?: string[] } = {}, children: Fake[] = []): Fake {
  const made: Fake = { localName, id: options.id ?? "", classList: options.classes ?? [], parentElement: null, parentNode: null, children, getRootNode: () => top_of(made), querySelectorAll: () => [] };
  for (const child of children) {
    child.parentElement = made;
    child.parentNode = made;
  }
  return made;
}
const top_of = (item: Fake): Fake => (item.parentElement ? top_of(item.parentElement) : item);
const every = (root: Fake): Fake[] => [root, ...root.children.flatMap(every)];

// Matches the three step shapes selector_of writes, joined by " > ", anchored anywhere.
function matches_step(item: Fake, step: string): boolean {
  if (step.startsWith("#")) return item.id === step.slice(1);
  const nth = step.match(/^(\w+):nth-of-type\((\d+)\)$/);
  if (nth) return item.localName === nth[1] && item.parentNode!.children.filter((sibling) => sibling.localName === nth[1]).indexOf(item) === Number(nth[2]) - 1;
  const [tag, ...classes] = step.split(".");
  return item.localName === tag && classes.every((name) => item.classList.includes(name));
}
const matching = (root: Fake, selector: string): Fake[] =>
  every(root).filter((item) => {
    let at: Fake | null = item;
    for (const step of selector.split(" > ").reverse()) {
      if (!at || !matches_step(at, step)) return false;
      at = at.parentElement;
    }
    return true;
  });

const fixture = (): Fake => {
  const root = node("html", {}, [
    node("body", {}, [
      node("header", { id: "top" }, [node("a", { classes: ["logo"] }), node("a", { classes: ["menu", "open"] }), node("a", { classes: ["menu"] })]),
      node("main", {}, [
        node("ul", { classes: ["list"] }, [node("li", { classes: ["on"] }), node("li", { classes: ["css-1a2b3c"] }), node("li", { classes: ["css-1a2b3c"] }), node("li")]),
        node("ol", {}, [node("li", { classes: ["css-xyz"] }), node("li")]),
        node("section", { id: "a1b2c3d4e5" }, [node("p"), node("p")]),
        node("section", { id: "9999" }, [node("button", { id: "save" })]),
        node("div", { id: "dup" }, [node("span")]),
        node("div", { id: "dup" }, [node("span", { classes: ["bad name"] })]),
      ]),
    ]),
  ]);
  for (const item of every(root)) item.querySelectorAll = (selector) => matching(root, selector);
  return root;
};

// The block between the two markers, run as a function of `selector_of`.
function port_in(file: string): (element: Fake) => string {
  const text = readFileSync(new URL(`../../browser_module/${file}`, import.meta.url), "utf8");
  const begin = text.indexOf("// selector_of port: begin");
  const end = text.indexOf("// selector_of port: end");
  assert.ok(begin >= 0 && end > begin, `${file} lost the markers of its selector_of port`);
  return new Function(`${text.slice(begin, end)}\nreturn selector_of;`)() as (element: Fake) => string;
}

test("both module copies of selector_of write the same selector as the web copy for every element of the fixture", () => {
  const root = fixture();
  const items = every(root);
  assert.ok(items.length > 20);
  for (const file of ["desertfox-chrome-hints.js", "desertfox-content-hints.js"]) {
    const port = port_in(file);
    for (const item of items) assert.equal(port(item), selector_of(item, (selector) => matching(root, selector).length), `${file} ${item.localName}#${item.id}`);
  }
});

test("the fixture covers every step shape: an id, a class, a position and a plain tag", () => {
  const root = fixture();
  const written = every(root).map((item) => selector_of(item, (selector) => matching(root, selector).length));
  for (const shape of [/^#top/, /\.menu/, /:nth-of-type\(\d\)/, /^main$|^body$/, /#save/]) assert.ok(written.some((text) => shape.test(text)), String(shape));
});
