import assert from "node:assert/strict";
import { test } from "node:test";
import { scroll_delta } from "../src/content/caret/scroll_delta.ts";

test("scroll_delta is zero while the box is inside the view", () => {
  assert.equal(scroll_delta({ low: 20, high: 40 }, { low: 0, high: 100 }, 10), 0);
});

test("scroll_delta brings a box below or above the view back with a margin", () => {
  assert.equal(scroll_delta({ low: 95, high: 115 }, { low: 0, high: 100 }, 10), 25);
  assert.equal(scroll_delta({ low: -30, high: -10 }, { low: 0, high: 100 }, 10), -40);
});

test("scroll_delta keeps a tall box inside the view, with only the room left beside it as margin", () => {
  // A 300px match and a 400px band leave 100px of margin, so the match lands whole inside the band.
  assert.equal(scroll_delta({ low: 500, high: 800 }, { low: 0, high: 400 }, 300), 500);
  assert.equal(scroll_delta({ low: -800, high: -500 }, { low: 0, high: 400 }, 300), -900);
  // Taller than the band: no margin, so the edge it came in by lines up with the band's edge.
  assert.equal(scroll_delta({ low: 500, high: 1000 }, { low: 0, high: 400 }, 500), 600);
  assert.equal(scroll_delta({ low: 50, high: 350 }, { low: 0, high: 400 }, 300), 0);
});
