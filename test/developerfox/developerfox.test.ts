import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { make_tmp_dir } from "../support/tmp_dir.ts";

const SCRIPT = join(import.meta.dirname, "..", "..", "tools", "developerfox", "developerfox.sh");

// HOME is a tmp dir so a stray write would show there, not in the real home.
function run_script(args: string[], env: Record<string, string>) {
  const home = make_tmp_dir("desertfox-home-");
  return spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: home, ...env } });
}

function make_profiles(dir: string, ini: string): void {
  writeFileSync(join(dir, "profiles.ini"), ini);
}

test("profile: the Install section wins, DEVELOPERFOX_INSTALL_HASH picks another, an absolute Default=1 profile is the fallback", (t) => {
  const dir = make_tmp_dir("desertfox-dfx-", t);
  for (const name of ["rel.one", "rel.two"]) mkdirSync(join(dir, name));
  const absolute = make_tmp_dir("desertfox-dfx-abs-", t);
  const env = { DEVELOPERFOX_PROFILES_INI: join(dir, "profiles.ini") };

  make_profiles(dir, "[Install111]\nDefault=rel.one\n\n[Install222]\nDefault=rel.two\n\n[Profile0]\nName=x\nIsRelative=1\nPath=rel.one\n");
  assert.equal(run_script(["profile"], env).stdout.trim(), join(dir, "rel.one"));
  assert.equal(run_script(["profile"], { ...env, DEVELOPERFOX_INSTALL_HASH: "222" }).stdout.trim(), join(dir, "rel.two"));

  // A hash that matches no section is an error, not a quiet fall back to another profile.
  const wrong = run_script(["profile"], { ...env, DEVELOPERFOX_INSTALL_HASH: "999" });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /no \[Install999\] section/);

  make_profiles(dir, `[Profile0]\nName=a\nIsRelative=1\nPath=rel.one\n\n[Profile1]\nName=b\nIsRelative=0\nPath=${absolute}\nDefault=1\n`);
  assert.equal(run_script(["profile"], env).stdout.trim(), absolute);

  make_profiles(dir, "[Profile0]\nName=a\nIsRelative=1\nPath=rel.one\n");
  const none = run_script(["profile"], env);
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /no default profile/);
});

test("profile-in-use: a live pid in the lock link counts, a dead one does not, no lock does not", (t) => {
  const dir = make_tmp_dir("desertfox-dfx-", t);
  const profile = join(dir, "p");
  mkdirSync(profile);
  make_profiles(dir, "[Profile0]\nName=a\nIsRelative=1\nPath=p\nDefault=1\n");
  const env = { DEVELOPERFOX_PROFILES_INI: join(dir, "profiles.ini") };
  assert.notEqual(run_script(["profile-in-use"], env).status, 0);

  symlinkSync(`127.0.0.1:+${process.pid}`, join(profile, "lock"));
  assert.equal(run_script(["profile-in-use"], env).status, 0);

  // A pid past the kernel's maximum never names a live process.
  unlinkSync(join(profile, "lock"));
  symlinkSync("127.0.0.1:+4194999", join(profile, "lock"));
  assert.notEqual(run_script(["profile-in-use"], env).status, 0);
});

test("run refuses before any build when Firefox runs on the profile", (t) => {
  const dir = make_tmp_dir("desertfox-dfx-", t);
  mkdirSync(join(dir, "p"));
  make_profiles(dir, "[Profile0]\nName=a\nIsRelative=1\nPath=p\nDefault=1\n");
  symlinkSync(`127.0.0.1:+${process.pid}`, join(dir, "p", "lock"));
  const result = run_script(["run"], { DEVELOPERFOX_PROFILES_INI: join(dir, "profiles.ini"), DEVELOPERFOX_DIR: join(dir, "out"), DEVELOPERFOX_BUILD_WORKTREE: join(dir, "wt") });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Firefox already runs/);
  assert.equal(existsSync(join(dir, "wt")), false);
});

test("build refuses the main checkout as build worktree", (t) => {
  const dir = make_tmp_dir("desertfox-dfx-", t);
  const main_checkout = spawnSync("git", ["-C", import.meta.dirname, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).stdout.trim().replace(/\/\.git$/, "");
  const result = run_script(["build"], { DEVELOPERFOX_VERSION: "1.0.0", DEVELOPERFOX_DIR: join(dir, "out"), DEVELOPERFOX_BUILD_WORKTREE: main_checkout });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /main checkout/);
});

test("build exits with a clear message while another build holds the lock", async (t) => {
  const dir = make_tmp_dir("desertfox-dfx-", t);
  const out = join(dir, "out");
  const holder = spawn("flock", [`${out}.lock`, "sleep", "30"], { detached: true });
  // Kills the whole group: flock runs sleep as a child.
  t.after(() => process.kill(-(holder.pid ?? 0)));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const result = run_script(["build"], { DEVELOPERFOX_VERSION: "1.0.0", DEVELOPERFOX_DIR: out, DEVELOPERFOX_BUILD_WORKTREE: join(dir, "wt") });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /another build is running/);
});
