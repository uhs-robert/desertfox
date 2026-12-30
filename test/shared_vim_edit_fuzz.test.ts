import assert from "node:assert/strict";
import { test } from "node:test";
import { field, press, SHIFT_VIEW, tokens } from "./support/vim_edit_run.ts";

// A fixed pseudo-random run of keys over awkward texts. Whatever the keys, the engine must answer with a valid edit and a caret inside the text, and never throw.
const KEYS = tokens('hjklwbeWBEgGfFtT;,0^$xXDCsSrYJ~pPoOiaIAdcyvVouU.123"aq _<Escape><C-r>dwiwawisas"\'`()[]{}bBW*#nN\u{1F600}\u{1F600}><');
const TEXTS = ["", "a", "\n", "one two\nthree", "  indented\n\n  more text.  Two sentences. here\n", "a,b,c\n\n\nd", "x  \n  y  ", "a\u{1F600}b\u{1F600}\u{1F600}\n\u{1F600}", "\u{1F600}", 'f("a)", [b\\)] {\n  c\n}\n"x" \'y\' `z`', "(\n)\n{\n\n}\n  }\n(", '"" "\\"" \\" a\n"', "a\nb\n\n \t\n\u{1F600}\n\n\nc\n.PP\n\f\nd"];

function generator(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

test("random keys keep the text, the caret and every edit valid", () => {
  const next = generator(7);
  for (let run = 0; run < 1500; run++) {
    const text = TEXTS[Math.floor(next() * TEXTS.length)]!;
    const f = field(text);
    f.view = SHIFT_VIEW;
    f.caret = Math.floor(next() * (text.length + 1));
    f.anchor = f.caret;
    for (let step = 0; step < 14; step++) {
      const key = KEYS[Math.floor(next() * KEYS.length)]!;
      const keys = f.inserting ? "<Escape>" : key;
      press(f, keys);
      assert.equal(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(f.text), false, `half an emoji in ${JSON.stringify(f.text)} after ${keys}`);
      assert.ok(f.caret >= 0 && f.caret <= f.text.length, `caret ${f.caret} in ${JSON.stringify(f.text)} after ${keys}`);
      if (!f.inserting && f.state.mode === "normal" && f.caret < f.text.length && f.text[f.caret] === "\n") assert.ok(f.caret === 0 || f.text[f.caret - 1] === "\n", `caret on a line break in ${JSON.stringify(f.text)} after ${keys}`);
    }
  }
});
