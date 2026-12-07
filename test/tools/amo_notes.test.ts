import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const TOOL = join(import.meta.dirname, "..", "..", "tools", "amo_notes.mjs");

function run(input: string) {
  return spawnSync(process.execPath, [TOOL], { input, encoding: "utf8" });
}

const title = (version: string) => `# DesertFox ${version}\n\n`;
const link = (version: string) => `\n\nFull release notes: https://github.com/uhs-robert/desertfox/releases/tag/v${version}`;

test("keeps only the intro and links to the release of the titled version", () => {
  const done = run(title("1.0.2") + "A short intro.\n\n## Features\n\n- One thing\n- Another thing\n\n## Fixes\n\n- A fix\n");
  assert.equal(done.status, 0);
  assert.equal(done.stdout, "A short intro." + link("1.0.2"));
});

test("a first heading of any level ends the intro, and an intro may hold bullets", () => {
  assert.equal(run(title("1.0.2") + "Intro.\n\n- point\n\n### Deep\n\nMore.\n").stdout, "Intro.\n\n- point" + link("1.0.2"));
});

test("a heading with up to three leading spaces or a tab after the marker ends the intro", () => {
  assert.equal(run(title("1.0.2") + "Intro.\n\n   ## Indented\n\nGone.\n").stdout, "Intro." + link("1.0.2"));
  assert.equal(run(title("1.0.2") + "Intro.\n\n##\tTabbed\n\nGone.\n").stdout, "Intro." + link("1.0.2"));
});

test("an empty heading ends the intro", () => {
  assert.equal(run(title("1.0.2") + "Intro.\n\n##\n\nGone.\n").stdout, "Intro." + link("1.0.2"));
});

test("a shorter fence line inside a longer fence stays as code", () => {
  assert.equal(run(title("1.0.2") + "Intro.\n\n````md\n```sh\nx\n```\n````\n").stdout, "Intro.\n\n```sh\nx\n```" + link("1.0.2"));
});

test("turns links into text and url, and strips bold and code ticks", () => {
  const done = run(title("1.0.2") + "See [the docs](https://example.com/a) and https://x.example.\n\n- **Bold** and `code` and [https://y.example](https://y.example)\n* star bullet\n");
  assert.equal(done.stdout, "See the docs (https://example.com/a) and https://x.example.\n\n- Bold and code and https://y.example\n- star bullet" + link("1.0.2"));
});

test("removes fence lines and keeps the code, and a # line in a fence is not a heading", () => {
  const done = run(title("1.0.2") + "Intro.\n\n```sh\n# a comment\njust test\n```\n\nAfter.\n\n## Later\n\nGone.\n");
  assert.equal(done.stdout, "Intro.\n\n# a comment\njust test\n\nAfter." + link("1.0.2"));
});

test("the link names the version of the title line", () => {
  assert.equal(run(title("0.0.0") + "Intro.\n").stdout, "Intro." + link("0.0.0"));
});

test("fails when the intro is missing, and says to write one", () => {
  for (const body of [title("1.0.2") + "## Fixes\n\n- A fix\n", title("1.0.2")]) {
    const done = run(body);
    assert.equal(done.status, 1);
    assert.match(done.stderr, /no intro/);
  }
});

test("fails without the title line", () => {
  const done = run("Intro.\n");
  assert.equal(done.status, 1);
  assert.match(done.stderr, /# DesertFox <version>/);
});

test("fails when the intro with the link is over the 3000 character AMO limit and names the length", () => {
  const done = run(title("1.0.2") + "a".repeat(3000));
  assert.equal(done.status, 1);
  assert.match(done.stderr, /characters long, but AMO accepts at most 3000/);
  assert.match(done.stderr, /RELEASE\.md/);
});

test("the full notes have no cap: a long section after the intro passes", () => {
  const done = run(title("1.0.2") + "Intro.\n\n## Fixes\n\n" + "- a fix\n".repeat(2000));
  assert.equal(done.status, 0);
  assert.equal(done.stdout, "Intro." + link("1.0.2"));
});

test("passes at exactly 3000 characters", () => {
  const fixed = [...link("1.0.2")].length;
  const done = run(title("1.0.2") + "a".repeat(3000 - fixed));
  assert.equal(done.status, 0);
  assert.equal([...done.stdout].length, 3000);
});

test("prints no trailing newline, so the sent text is the counted text", () => {
  assert.ok(run(title("1.0.2") + "Intro.\n").stdout.endsWith("v1.0.2"));
});

test("counts code points, not UTF-16 units", () => {
  const fixed = [...link("1.0.2")].length;
  assert.equal(run(title("1.0.2") + "\u{1F98A}".repeat(3000 - fixed)).status, 0);
  const done = run(title("1.0.2") + "\u{1F98A}".repeat(3001 - fixed));
  assert.equal(done.status, 1);
  assert.match(done.stderr, /3001 characters long/);
});

test("3000 characters reach jq as 3000 characters", () => {
  const converted = run(title("1.0.2") + "a".repeat(3000 - [...link("1.0.2")].length)).stdout;
  const dir = mkdtempSync(join(tmpdir(), "amo-notes-"));
  const file = join(dir, "notes.txt");
  writeFileSync(file, converted);
  const sent = spawnSync("jq", ["-n", "--rawfile", "notes", file, "$notes | length"], { encoding: "utf8" });
  rmSync(dir, { recursive: true });
  assert.equal(sent.stdout.trim(), "3000");
});
