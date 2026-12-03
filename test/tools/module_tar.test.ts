import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
// @ts-expect-error The tool is plain JavaScript without types.
import { module_tar, ustar } from "../../tools/module_tar.mjs";
import { module_install_command } from "../../src/shared/native_host.ts";
import { make_tmp_dir } from "../support/tmp_dir.ts";

const repo = join(import.meta.dirname, "..", "..");
const module_dir = join(repo, "browser_module");
const loader_names = ["autoconfig.js", "mozilla.cfg"];
const module_names = readdirSync(module_dir).filter((name) => /^desertfox-[a-z0-9-]+\.js$/.test(name));
const tar_paths = ["install.sh", ...loader_names.map((name) => `loader/${name}`), ...module_names].sort();
const namespaces_work = spawnSync("unshare", ["-r", "true"]).status === 0;

function run(command: string, args: string[], options: { cwd?: string; input?: Buffer; env?: NodeJS.ProcessEnv } = {}): string {
  const result = spawnSync(command, args, { ...options, encoding: "utf8" });
  assert.equal(result.status, 0, `${command} ${args.join(" ")}: ${result.stderr}`);
  assert.equal(result.stderr, "", `${command} ${args.join(" ")} warned`);
  return result.stdout;
}

function unpack(t: TestContext, tar: Buffer): string {
  const dir = make_tmp_dir("desertfox-module-tar-unpacked-", t);
  run("tar", ["-xpf", "-", "-C", dir], { input: tar });
  return dir;
}

// A folder with the files the stamp reads, written in the given order under the given umask.
function checkout(t: TestContext, umask: number, reversed: boolean): string {
  const dir = make_tmp_dir("desertfox-module-tar-checkout-", t);
  const old_umask = process.umask(umask);
  try {
    for (const name of ["browser_module/loader", "host", "tools"]) mkdirSync(join(dir, name), { recursive: true });
    const paths = [...tar_paths.map((path) => `browser_module/${path}`), ...["desertfox-host", "desertfox-bridge", "desertfox", "install.sh"].map((name) => `host/${name}`), "tools/release_stamp.mjs", "tools/module_tar.mjs"];
    for (const path of reversed ? paths.reverse() : paths) {
      const is_executable = path.endsWith("install.sh");
      writeFileSync(join(dir, path), readFileSync(join(repo, path)), { mode: is_executable ? 0o777 : 0o666 });
    }
  } finally {
    process.umask(old_umask);
  }
  return dir;
}

function stamp(dir: string): { tar: Buffer; hashes: Record<string, unknown> } {
  run(process.execPath, ["tools/release_stamp.mjs", "1.2.3"], { cwd: dir, env: { ...process.env, RELEASE_ASSETS_DIR: "assets" } });
  return { tar: readFileSync(join(dir, "assets/desertfox-module.tar")), hashes: JSON.parse(readFileSync(join(dir, "assets/host_sha256.json"), "utf8")) };
}

test("the tar holds install.sh, the loader and every module file with fixed modes, owner and time", () => {
  const listing = run("tar", ["--numeric-owner", "--utc", "--full-time", "-tvf", "-"], { input: module_tar(module_dir) }).trimEnd().split("\n").map((line) => line.split(/\s+/));
  assert.deepEqual(listing.map((fields) => fields.at(-1)), tar_paths);
  for (const [mode, owner, , day, time, path] of listing) {
    assert.deepEqual([mode, owner, day, time], [path === "install.sh" ? "-rwxr-xr-x" : "-rw-r--r--", "0/0", "1970-01-01", "00:00:00"], String(path));
  }
});

test("the system tar unpacks the same bytes and modes as the checkout holds", (t) => {
  const dir = unpack(t, module_tar(module_dir));
  for (const path of tar_paths) {
    assert.ok(readFileSync(join(dir, path)).equals(readFileSync(join(module_dir, path))), path);
    assert.equal(statSync(join(dir, path)).mode & 0o777, path === "install.sh" ? 0o755 : 0o644, path);
  }
});

test("the stamp writes the same tar and hashes twice, under umask 022 and 077 and in any file order", (t) => {
  const usual = checkout(t, 0o022, false);
  const strict = checkout(t, 0o077, true);
  assert.notEqual(statSync(join(usual, "browser_module/install.sh")).mode, statSync(join(strict, "browser_module/install.sh")).mode);
  const first = stamp(usual);
  for (const again of [stamp(usual), stamp(strict)]) {
    assert.ok(again.tar.equals(first.tar));
    assert.deepEqual(again.hashes, first.hashes);
  }
  assert.ok(module_tar(module_dir).equals(first.tar), "the tar depends on no path outside the module folder");
});

test("the entry order is by path, whatever order the files come in", () => {
  const files = ["b", "a/c", "B", "a-b", "a"].map((path) => ({ path, mode: 0o644, data: Buffer.from(path) }));
  const tar = ustar(files);
  assert.ok(ustar(files.toReversed()).equals(tar));
  assert.deepEqual(run("tar", ["-tf", "-"], { input: tar }).trimEnd().split("\n"), ["B", "a", "a-b", "a/c", "b"]);
});

test("the module hash sits beside install_sh and never inside sha256", (t) => {
  const { tar, hashes } = stamp(checkout(t, 0o022, false));
  assert.deepEqual(Object.keys(hashes), ["version", "sha256", "install_sh", "module_tar"]);
  assert.deepEqual(Object.keys(hashes.sha256 as object), ["desertfox-host", "desertfox-bridge", "desertfox"]);
  assert.equal(hashes.module_tar, createHash("sha256").update(tar).digest("hex"));
});

test("every file size pads to whole blocks and unpacks to the same size", (t) => {
  for (const size of [0, 1, 511, 512, 513, 1024, 100_000]) {
    const tar = ustar([{ path: "first", mode: 0o644, data: Buffer.alloc(size, "x") }, { path: "second", mode: 0o644, data: Buffer.from("after") }]);
    assert.equal(tar.length, 512 * (2 + Math.ceil(size / 512) + 1 + 2), `${size} bytes`);
    const dir = unpack(t, tar);
    assert.ok(readFileSync(join(dir, "first")).equals(Buffer.alloc(size, "x")), `${size} bytes`);
    assert.equal(readFileSync(join(dir, "second"), "utf8"), "after", `${size} bytes`);
  }
});

test("a name of 100 bytes unpacks, and a longer, unsafe or double name fails", (t) => {
  const longest = "a".repeat(100);
  const file = (path: string) => ({ path, mode: 0o644, data: Buffer.from("x") });
  assert.deepEqual(readdirSync(unpack(t, ustar([file(longest)]))), [longest]);
  assert.throws(() => ustar([file("a".repeat(101))]), /longer than the 100 byte ustar name/);
  for (const path of ["", "/etc/x", "../x", "loader/../x", "./x", "loader/.mozilla.cfg.swp", "x\n", "é"]) assert.throws(() => ustar([file(path)]), /not a plain relative path/, JSON.stringify(path));
  assert.throws(() => ustar([file("x"), file("x")]), /same path/);
  assert.throws(() => ustar([{ ...file("x"), mode: 0o100000000 }]), /does not fit/);
});

test("a linked module file, a folder in the loader or a folder with no module file fails", (t) => {
  const copy = () => {
    const dir = make_tmp_dir("desertfox-module-tar-source-", t);
    cpSync(module_dir, dir, { recursive: true });
    return dir;
  };
  const linked = copy();
  symlinkSync(join(module_dir, "install.sh"), join(linked, "desertfox-linked.js"));
  assert.throws(() => module_tar(linked), /desertfox-linked\.js is not a plain file/);
  const nested = copy();
  mkdirSync(join(nested, "loader/sub"));
  assert.throws(() => module_tar(nested), /loader\/sub is not a plain file/);
  const empty = make_tmp_dir("desertfox-module-tar-source-", t);
  mkdirSync(join(empty, "loader"));
  assert.throws(() => module_tar(empty), /no module files/);
});

test("a stamp with no module files fails and writes no hashes", (t) => {
  const dir = checkout(t, 0o022, false);
  const bare = make_tmp_dir("desertfox-module-tar-bare-", t);
  cpSync(dir, bare, { recursive: true, filter: (source) => !/\/desertfox-[a-z0-9-]+\.js$/.test(source) });
  const result = spawnSync(process.execPath, ["tools/release_stamp.mjs", "1.2.3"], { cwd: bare, env: { ...process.env, RELEASE_ASSETS_DIR: "assets" }, encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /no module files/);
  assert.ok(!existsSync(join(bare, "assets/host_sha256.json")));
});

test("the unpacked tar installs and uninstalls the module with its own install.sh", { skip: !namespaces_work }, (t) => {
  const source = unpack(t, module_tar(module_dir));
  const firefox = make_tmp_dir("desertfox-module-tar-firefox-", t);
  mkdirSync(join(firefox, "defaults/pref"), { recursive: true });
  for (const name of [".", "defaults", "defaults/pref"]) chmodSync(join(firefox, name), 0o755);
  // A user namespace maps the test user to root, so the root checks pass with no sudo.
  const as_root = (...args: string[]) => run("unshare", ["-r", join(source, "install.sh"), ...args], { cwd: "/", env: { ...process.env, DESERTFOX_FIREFOX_DIR: firefox } });
  const said = as_root();
  assert.ok(said.includes("Remove everything this script wrote with its option --uninstall. The page of :browser_module.install in DesertFox shows how.\n"), said);
  assert.match(said, /Restart at once after an update too/);
  assert.deepEqual(readdirSync(join(firefox, "chrome.d")).sort(), module_names.toSorted());
  for (const name of module_names) assert.ok(readFileSync(join(firefox, "chrome.d", name)).equals(readFileSync(join(module_dir, name))), name);
  assert.ok(existsSync(join(firefox, "mozilla.cfg")) && existsSync(join(firefox, "defaults/pref/autoconfig.js")));
  as_root("--uninstall");
  assert.deepEqual(readdirSync(join(firefox, "chrome.d")), []);
  assert.ok(!existsSync(join(firefox, "mozilla.cfg")));
});

// The pasted command with `unshare -r` for sudo and the tar on stdin for curl. The folder goes in by the form the page's fold names.
test("the pasted command installs from a good tar and runs nothing from a changed or empty one", { skip: !namespaces_work }, (t) => {
  const tar = module_tar(module_dir);
  const firefox = make_tmp_dir("desertfox-module-command-firefox-", t);
  mkdirSync(join(firefox, "defaults/pref"), { recursive: true });
  for (const name of [".", "defaults", "defaults/pref"]) chmodSync(join(firefox, name), 0o755);
  const root_tmp = make_tmp_dir("desertfox-module-command-tmp-", t);
  const paste = (input: Buffer, option?: "--uninstall") => {
    const command = module_install_command("1.2.3", createHash("sha256").update(tar).digest("hex"), option);
    const body = command.split(" | sudo sh -c '")[1]!.slice(0, -1).replace("bash install.sh", `DESERTFOX_FIREFOX_DIR=${firefox} bash install.sh`);
    return spawnSync("unshare", ["-r", "sh", "-c", body], { cwd: "/", input, encoding: "utf8", env: { ...process.env, TMPDIR: root_tmp } });
  };
  const changed = Buffer.from(tar);
  changed[600] = changed[600]! ^ 1;
  for (const [name, input] of [["changed", changed], ["empty", Buffer.alloc(0)]] as const) {
    const result = paste(input);
    assert.notEqual(result.status, 0, name);
    assert.ok(!existsSync(join(firefox, "chrome.d")), `${name} wrote nothing`);
    assert.deepEqual(readdirSync(root_tmp), [], `${name} left no download behind`);
  }
  const installed = paste(tar);
  assert.equal(installed.status, 0, installed.stderr);
  assert.deepEqual(readdirSync(join(firefox, "chrome.d")).sort(), module_names.toSorted());
  assert.deepEqual(readdirSync(root_tmp), []);
  assert.equal(paste(tar, "--uninstall").status, 0);
  assert.deepEqual(readdirSync(join(firefox, "chrome.d")), []);
});
