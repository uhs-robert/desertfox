import assert from "node:assert/strict";
import { test } from "node:test";
import { load_ui_style } from "../../src/background/ui_style_source.ts";

// The read cache lives for the process, so the steps share one test and run in this order: the fallback style stays unread until the second step.
test("a failed read is not cached, an unreadable style falls back to reticle, and a read name is served from the cache", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    let fail = true;
    const flaky = async (path: string) => {
      if (fail) throw new Error("not yet");
      return `text of ${path}`;
    };
    assert.equal(await load_ui_style("neovim", flaky), undefined);
    assert.equal(await load_ui_style("reticle", flaky), undefined);
    fail = false;
    assert.deepEqual(await load_ui_style("neovim", flaky), { name: "neovim", panels: "text of ui_styles/neovim/panels.css" });

    const only_reticle = async (path: string) => {
      if (!path.includes("/reticle/")) throw new Error("missing");
      return `text of ${path}`;
    };
    assert.deepEqual(await load_ui_style("broken", only_reticle), { name: "reticle", panels: "text of ui_styles/reticle/panels.css" });

    const reads: string[] = [];
    const counting = async (path: string) => (reads.push(path), `text of ${path}`);
    assert.deepEqual(await load_ui_style("reticle", counting), { name: "reticle", panels: "text of ui_styles/reticle/panels.css" });
    assert.deepEqual(await load_ui_style("quiet", counting), { name: "quiet", panels: "text of ui_styles/quiet/panels.css" });
    assert.deepEqual(await load_ui_style("quiet", counting), { name: "quiet", panels: "text of ui_styles/quiet/panels.css" });
    assert.deepEqual(reads, ["ui_styles/quiet/panels.css"]);
  } finally {
    console.warn = warn;
  }
});
