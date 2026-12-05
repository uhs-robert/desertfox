import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "../../src/shared/command.ts";
import { make_open_tabs_list_handler } from "../../src/commands/open_tabs_list.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import "../../src/background/command_modules.ts";

const CTX: CommandContext = { tab_id: 7, window_id: 3, frame_id: 0, mode: "normal" };

function run_with(text: string, fail_each = 0) {
  const log: string[] = [];
  const handler = make_open_tabs_list_handler({
    read_text: async (_ctx, register) => (log.push(`read ${JSON.stringify(register)}`), text),
    open_many: async (_ctx, urls, where, report, options) => {
      log.push(`open ${where} unloaded=${options.unloaded} ${urls.join(" ")}`);
      await report(fail_each);
    },
    toast: async (_ctx, kind, message) => void log.push(`${kind} ${message}`),
  });
  return { log, run: (register?: string) => handler(CTX, register === undefined ? {} : { register }) };
}

test("a hostile clipboard opens only its http and https lines, and the toast counts what it skipped", async () => {
  const text = ["https://ok.example/", "javascript:alert(1)", "- [a](data:text/html,x)", "- [[file:///etc/passwd][p]]", "about:config", "moz-extension://x/y.html", "https://ok.example/", "http://two.example/"].join("\n");
  const { log, run } = run_with(text);
  await run("a");
  assert.deepEqual(log, ['read "a"', "open background unloaded=true https://ok.example/ http://two.example/", "warning Opened 2 tabs, skipped 6"]);
});

test("a title line counts as skipped, and a blank window break does not", async () => {
  const { log, run } = run_with("A title\nhttps://a.example/\n\nhttps://b.example/");
  await run();
  assert.deepEqual(log.slice(1), ["open background unloaded=true https://a.example/ https://b.example/", "warning Opened 2 tabs, skipped 1"]);
});

test("a clean list says success, and a one-tab list says tab", async () => {
  const { log, run } = run_with("- [A](https://a.example/)");
  await run();
  assert.deepEqual(log.slice(1), ["open background unloaded=true https://a.example/", "success Opened 1 tab"]);
});

test("a clipboard with no web address refuses and opens nothing", async () => {
  for (const text of ["", "javascript:alert(1)\ndata:text/html,x", "just words"]) {
    const { log, run } = run_with(text);
    await assert.rejects(run(), /No web addresses to open/);
    assert.equal(log.some((line) => line.startsWith("open")), false);
  }
});

test("a list that the browser refuses in full refuses", async () => {
  await assert.rejects(run_with("https://a.example/", 1).run(), /None of the addresses could be opened/);
});

test("the command is not open to the bridge", () => {
  const command = registry.get("open.tabs_list")!;
  assert.equal(command.bridge, false);
  assert.equal(command.name, "pastetabs");
});
