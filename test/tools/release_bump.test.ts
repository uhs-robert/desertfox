import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { make_tmp_dir } from "../support/tmp_dir.ts";

const justfile = new URL("../../justfile", import.meta.url).pathname;
const has_tools = ["just", "jq", "npm"].every((tool) => spawnSync(tool, ["--version"]).error === undefined);

// A scratch project with the three version files, so the real recipes run without touching the repo.
function make_project(t: import("node:test").TestContext, version: string): string {
  const dir = make_tmp_dir("desertfox-release-bump-", t);
  // Recipes call `just` again, which looks for the justfile in the working directory.
  copyFileSync(justfile, join(dir, "justfile"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "scratch", version }));
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ name: "scratch", version, lockfileVersion: 3, requires: true, packages: { "": { name: "scratch", version } } }));
  writeFileSync(join(dir, "src", "manifest.json"), JSON.stringify({ version }));
  return dir;
}

function run_recipe(dir: string, ...recipe: string[]) {
  return spawnSync("just", ["--yes", "--justfile", join(dir, "justfile"), "--working-directory", dir, ...recipe], { encoding: "utf8" });
}

const read_version = (dir: string, file: string) => (JSON.parse(readFileSync(join(dir, file), "utf8")) as { version: string }).version;

test("release_next_version predicts patch and minor bumps and refuses anything else", { skip: !has_tools }, (t) => {
  const dir = make_project(t, "1.0.3");
  assert.equal(run_recipe(dir, "release_next_version").stdout.trim(), "1.0.4");
  assert.equal(run_recipe(dir, "release_next_version", "patch").stdout.trim(), "1.0.4");
  assert.equal(run_recipe(dir, "release_next_version", "minor").stdout.trim(), "1.1.0");
  for (const bad of ["major", "Minor", "", "1.1.0", "patch;ls"]) {
    const refused = run_recipe(dir, "release_next_version", bad);
    assert.notEqual(refused.status, 0, bad);
    assert.match(refused.stderr, /takes 'patch' or 'minor'/, bad);
  }
});

test("release_bump writes the predicted version to package.json, package-lock.json and the manifest", { skip: !has_tools }, (t) => {
  for (const [bump, expected] of [["patch", "1.0.4"], ["minor", "1.1.0"]] as const) {
    const dir = make_project(t, "1.0.3");
    const done = run_recipe(dir, "release_bump", bump);
    assert.equal(done.status, 0, done.stderr);
    for (const file of ["package.json", "package-lock.json", "src/manifest.json"]) assert.equal(read_version(dir, file), expected, `${bump}: ${file}`);
  }
  const dir = make_project(t, "1.0.3");
  const plain = run_recipe(dir, "release_bump");
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(read_version(dir, "src/manifest.json"), "1.0.4");
});

test("release refuses a bad bump before it reads the release text or touches a version", { skip: !has_tools }, (t) => {
  const dir = make_project(t, "1.0.3");
  const refused = run_recipe(dir, "release", "major");
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /takes 'patch' or 'minor', not 'major'/);
  assert.equal(read_version(dir, "package.json"), "1.0.3");
});
