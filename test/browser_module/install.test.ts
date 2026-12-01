import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { make_tmp_dir } from "../support/tmp_dir.ts";

const script = new URL("../../browser_module/install.sh", import.meta.url).pathname;
const module_dir = new URL("../../browser_module/", import.meta.url).pathname;
const module_names = readdirSync(module_dir).filter((name) => /^desertfox-[a-z0-9-]+\.js$/.test(name)).sort();

// A user namespace maps the test user to root, so the root checks pass on files the test owns, with no sudo.
const as_root = (firefox_dir: string, ...args: string[]) => as_root_with(firefox_dir, {}, ...args);
const as_root_with = (firefox_dir: string, env: Record<string, string>, ...args: string[]) =>
  spawnSync("unshare", ["-r", "bash", script, ...args], { env: { ...process.env, DESERTFOX_FIREFOX_DIR: firefox_dir, ...env }, encoding: "utf8" });
const as_user = (firefox_dir: string, ...args: string[]) => spawnSync("bash", [script, ...args], { env: { ...process.env, DESERTFOX_FIREFOX_DIR: firefox_dir }, encoding: "utf8" });

const namespaces_work = spawnSync("unshare", ["-r", "true"]).status === 0;

const foreign_cfg = "// foreign loader\nServices.obs.addObserver(load, 'browser-delayed-startup-finished'); // reads chrome.d\n";
const pref_text = (filename = "mozilla.cfg", obscure = "0", sandbox = "false") =>
  [`pref("general.config.filename", "${filename}");`, obscure && `pref("general.config.obscure_value", ${obscure});`, sandbox && `pref("general.config.sandbox_enabled", ${sandbox});`].filter(Boolean).join("\n") + "\n";
const shipped = (name: string) => readFileSync(join(module_dir, "loader", name), "utf8");

// A Firefox install folder. By default another tool's loader is in place, so the script adds none. Pass prefs: {} and cfg: null for a folder with no AutoConfig.
function make_firefox(t: Parameters<typeof make_tmp_dir>[1], { prefs = { "autoconfig.js": pref_text() } as Record<string, string>, cfg = foreign_cfg as string | null, drop_in = true } = {}) {
  const dir = make_tmp_dir("desertfox-module-install-", t);
  mkdirSync(join(dir, "defaults", "pref"), { recursive: true, mode: 0o755 });
  for (const [name, text] of Object.entries(prefs)) writeFileSync(join(dir, "defaults", "pref", name), text);
  if (cfg !== null) writeFileSync(join(dir, "mozilla.cfg"), cfg);
  if (drop_in) mkdirSync(join(dir, "chrome.d"), { mode: 0o755 });
  return dir;
}
const without_loader = (t: Parameters<typeof make_tmp_dir>[1], drop_in = true) => make_firefox(t, { prefs: {}, cfg: null, drop_in });

// Every path under the folder with its mode and content, to assert that a refused run changed nothing.
function snapshot(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return `${path} ${lstatSync(path).mode.toString(8)} ${entry.isFile() ? readFileSync(path, "utf8").length : ""}`;
    })
    .sort();
}

function refused(dir: string, pattern: RegExp, ...args: string[]) {
  const before = snapshot(dir);
  const result = as_root(dir, ...args);
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, pattern);
  assert.deepEqual(snapshot(dir), before, "a refused run must change nothing");
}

// A `mv` that fails when its target ends in the given name, to interrupt the install at one write step.
function mv_failing_on(t: Parameters<typeof make_tmp_dir>[1], target_suffix: string) {
  const shims = make_tmp_dir("desertfox-module-install-shims-", t);
  writeFileSync(join(shims, "mv"), `#!/usr/bin/env bash\ncase "\${!#}" in *${target_suffix}) exit 1 ;; esac\nexec /usr/bin/mv "$@"\n`, { mode: 0o755 });
  return { PATH: `${shims}:${process.env.PATH}` };
}

test("the folder holds the core and at least one feature file, and every feature sorts after the core", () => {
  assert.ok(module_names.includes("desertfox-browser.js"));
  assert.ok(module_names.length >= 2);
  assert.equal(module_names[0], "desertfox-browser.js", "a feature file that sorts before the core loads before the core exists");
});

test("install puts every module file in chrome.d as 0644, keeps other drop-ins and leaves another tool's loader alone", { skip: !namespaces_work }, (t) => {
  const dir = make_firefox(t);
  writeFileSync(join(dir, "chrome.d", "bigicons.uc.js"), "// other\n");
  const result = as_root(dir);
  assert.equal(result.status, 0, result.stderr);
  for (const name of module_names) {
    assert.equal(readFileSync(join(dir, "chrome.d", name), "utf8"), readFileSync(join(module_dir, name), "utf8"));
  }
  assert.deepEqual(readdirSync(join(dir, "chrome.d")).sort(), ["bigicons.uc.js", ...module_names].sort());
  assert.equal(readFileSync(join(dir, "mozilla.cfg"), "utf8"), foreign_cfg);
  assert.equal(readFileSync(join(dir, "defaults", "pref", "autoconfig.js"), "utf8"), pref_text());
  assert.match(result.stdout, /desertfox\.browser_module\.enabled/);
});

test("install keeps every module file when the name list is larger than the pipe buffer", { skip: !namespaces_work }, (t) => {
  // 270 names of 249 bytes (the longest that leaves room for the .part temp name) are about 67 KiB, over the 64 KiB pipe buffer. A pipe from printf then blocks until grep reads, so a grep -q that quits on its first match breaks the pipe every run.
  const source = make_tmp_dir("desertfox-module-install-source-", t);
  copyFileSync(script, join(source, "install.sh"));
  const names = Array.from({ length: 270 }, (_, index) => `desertfox-${String(index).padStart(3, "0")}${"a".repeat(233)}.js`);
  for (const name of names) writeFileSync(join(source, name), "// big\n");
  const dir = without_loader(t);
  const result = spawnSync("unshare", ["-r", "bash", join(source, "install.sh"), "--no-loader"], { env: { ...process.env, DESERTFOX_FIREFOX_DIR: dir }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /^removed /m);
  assert.deepEqual(readdirSync(join(dir, "chrome.d")).sort(), names);
});

test("install removes a module file the checkout no longer has, and uninstall removes only module files", { skip: !namespaces_work }, (t) => {
  const dir = make_firefox(t);
  writeFileSync(join(dir, "chrome.d", "desertfox-old-feature.js"), "// gone\n");
  writeFileSync(join(dir, "chrome.d", "bigicons.uc.js"), "// other\n");
  assert.equal(as_root(dir).status, 0);
  assert.ok(!existsSync(join(dir, "chrome.d", "desertfox-old-feature.js")));
  const result = as_root(dir, "--uninstall");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(join(dir, "chrome.d")), ["bigicons.uc.js"]);
  assert.ok(existsSync(join(dir, "mozilla.cfg")));
});

test("install refuses a missing, linked or group-writable folder, and a run without root", { skip: !namespaces_work }, (t) => {
  const missing = make_firefox(t, { drop_in: false });
  assert.match(as_root(missing).stderr, /chrome\.d is missing/);
  assert.ok(!existsSync(join(missing, "chrome.d")), "the script must never create the folder");

  const linked = make_firefox(t, { drop_in: false });
  const elsewhere = make_tmp_dir("desertfox-module-install-", t);
  symlinkSync(elsewhere, join(linked, "chrome.d"));
  assert.match(as_root(linked).stderr, /not a real folder/);
  assert.deepEqual(readdirSync(elsewhere), []);

  const open = make_firefox(t);
  chmodSync(join(open, "chrome.d"), 0o775);
  assert.match(as_root(open).stderr, /written by group or others/);
  assert.deepEqual(readdirSync(join(open, "chrome.d")), []);

  const plain = make_firefox(t);
  const result = as_user(plain);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /sudo/);
});

// In a user namespace every file the test can make belongs to root, so a `stat` ahead on PATH gives the folder another owner.
test("install refuses a folder that root does not own", { skip: !namespaces_work }, (t) => {
  const dir = make_firefox(t);
  const shims = make_tmp_dir("desertfox-module-install-shims-", t);
  writeFileSync(join(shims, "stat"), `#!/usr/bin/env bash\nif [ "$1" = -c ] && [ "$2" = %u ]; then echo 1000; else exec /usr/bin/env -u PATH PATH=/usr/bin:/bin stat "$@"; fi\n`, { mode: 0o755 });
  const result = as_root_with(dir, { PATH: `${shims}:${process.env.PATH}` });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not owned by root/);
  assert.deepEqual(readdirSync(join(dir, "chrome.d")), []);
});

test("install refuses an unknown argument", { skip: !namespaces_work }, (t) => {
  const result = as_root(make_firefox(t), "--force");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unknown argument/);
});

const mode_of = (path: string) => statSync(path).mode & 0o777;
const pref_path = (dir: string, name = "autoconfig.js") => join(dir, "defaults", "pref", name);

test("with no AutoConfig, install writes the loader after the module, cfg before autoconfig.js, as 0644, and prints each file and the removal command", { skip: !namespaces_work }, (t) => {
  const dir = without_loader(t, false);
  const result = as_root(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(dir, "mozilla.cfg"), "utf8"), shipped("mozilla.cfg"));
  assert.equal(readFileSync(pref_path(dir), "utf8"), shipped("autoconfig.js"));
  assert.equal(mode_of(join(dir, "mozilla.cfg")), 0o644);
  assert.equal(mode_of(pref_path(dir)), 0o644);
  assert.equal(mode_of(join(dir, "chrome.d")), 0o755);
  assert.deepEqual(readdirSync(join(dir, "chrome.d")).sort(), module_names);
  assert.deepEqual(readdirSync(join(dir, "defaults", "pref")), ["autoconfig.js"]);
  const written = [...result.stdout.matchAll(/^wrote (.*)$/gm)].map((match) => match[1]);
  assert.deepEqual(written.slice(-2), [join(dir, "mozilla.cfg"), pref_path(dir)]);
  assert.ok(written.indexOf(join(dir, "chrome.d", "desertfox-browser.js")) < written.indexOf(join(dir, "mozilla.cfg")));
  assert.match(result.stdout, /^Remove everything this script wrote with its option --uninstall\./m);
  assert.match(result.stdout, /sudo rm \S+autoconfig\.js \S+mozilla\.cfg/);
});

test("a second install rewrites no loader file, and a lost cfg of ours is written back", { skip: !namespaces_work }, (t) => {
  const dir = without_loader(t);
  assert.equal(as_root(dir).status, 0);
  const again = as_root(dir);
  assert.equal(again.status, 0, again.stderr);
  assert.doesNotMatch(again.stdout, /wrote .*(mozilla\.cfg|autoconfig\.js)/);
  rmSync(join(dir, "mozilla.cfg"));
  const repaired = as_root(dir);
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.match(repaired.stdout, /wrote .*mozilla\.cfg/);
  assert.doesNotMatch(repaired.stdout, /wrote .*autoconfig\.js/);
  assert.equal(readFileSync(join(dir, "mozilla.cfg"), "utf8"), shipped("mozilla.cfg"));
});

test("an orphan cfg of ours is taken over, and one that is not ours stops the install", { skip: !namespaces_work }, (t) => {
  const ours = without_loader(t);
  writeFileSync(join(ours, "mozilla.cfg"), shipped("mozilla.cfg"));
  assert.equal(as_root(ours).status, 0);
  assert.equal(readFileSync(pref_path(ours), "utf8"), shipped("autoconfig.js"));
  const foreign = without_loader(t);
  writeFileSync(join(foreign, "mozilla.cfg"), "// somebody else's\n");
  refused(foreign, /mozilla\.cfg exists and is not ours/);
  const edited = without_loader(t);
  writeFileSync(join(edited, "mozilla.cfg"), shipped("mozilla.cfg") + "// edited\n");
  refused(edited, /not ours/);
});

test("a loader that reads chrome.d is left alone, several pref files with the same values included", { skip: !namespaces_work }, (t) => {
  const dir = make_firefox(t, { prefs: { "autoconfig.js": pref_text(), "zz-other.js": 'pref("browser.x", 1);\n// pref("general.config.filename", "other.cfg");\n', "aa.js": pref_text("mozilla.cfg", "", "") } });
  const result = as_root(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /autoconfig\.js|mozilla\.cfg/);
  assert.equal(readFileSync(join(dir, "mozilla.cfg"), "utf8"), foreign_cfg);
});

test("a foreign AutoConfig that cannot be shown to read chrome.d stops the install and changes nothing", { skip: !namespaces_work }, (t) => {
  refused(make_firefox(t, { cfg: "// reads something else\n" }), /does not read chrome\.d/);
  refused(make_firefox(t, { cfg: null }), /Firefox will not start/);
  refused(make_firefox(t, { prefs: { "autoconfig.js": pref_text("mozilla.cfg", "0", "") } }), /sandbox_enabled unset/);
  refused(make_firefox(t, { prefs: { "autoconfig.js": pref_text("mozilla.cfg", "0", "true") } }), /sandbox_enabled true/);
  refused(make_firefox(t, { prefs: { "autoconfig.js": pref_text("mozilla.cfg", "13", "false") } }), /obscure_value 13/);
  refused(make_firefox(t, { prefs: { "autoconfig.js": pref_text("mozilla.cfg", "", "false") } }), /obscure_value unset/);
});

test("an AutoConfig line the script cannot read for certain stops the install", { skip: !namespaces_work }, (t) => {
  const unreadable = [
    `${pref_text()}pref("general.config.url", "https://example.invalid/x.cfg");\n`,
    `${pref_text()}lockPref("general.config.sandbox_enabled", true);\n`,
    `${pref_text()}pref("general.config.filename", name);\n`,
    `/* general.config.filename */\n${pref_text()}`,
    pref_text("sub/mozilla.cfg"),
    'pref("general.config.url", "https://example.invalid/x.cfg");\n',
  ];
  for (const text of unreadable) refused(make_firefox(t, { prefs: { "autoconfig.js": text } }), /cannot read|cannot be read|without a filename|not a plain/);
  refused(make_firefox(t, { prefs: { "autoconfig.js": pref_text(), "zz.js": pref_text("other.cfg") } }), /different values/);
});

test("autoconfig.js without prefs the script reads, or a pref file naming a cfg that is not there, stops the install", { skip: !namespaces_work }, (t) => {
  const odd = without_loader(t);
  writeFileSync(pref_path(odd), "// empty\n");
  refused(odd, /cannot read it/);
  const linked = without_loader(t);
  symlinkSync("/nonexistent", join(linked, "mozilla.cfg"));
  refused(linked, /not ours/);
  const mixed = without_loader(t);
  writeFileSync(pref_path(mixed), shipped("autoconfig.js"));
  writeFileSync(join(mixed, "mozilla.cfg"), foreign_cfg);
  refused(mixed, /autoconfig\.js is ours but mozilla\.cfg is not/);
  const overridden = without_loader(t);
  writeFileSync(pref_path(overridden), shipped("autoconfig.js"));
  writeFileSync(join(overridden, "mozilla.cfg"), shipped("mozilla.cfg"));
  writeFileSync(pref_path(overridden, "zz.js"), pref_text("other.cfg"));
  refused(overridden, /different values/);
});

test("scripts in chrome.d that are not ours stop a loader install unless --run-existing, and --no-loader writes no loader", { skip: !namespaces_work }, (t) => {
  const dir = without_loader(t);
  writeFileSync(join(dir, "chrome.d", "bigicons.uc.js"), "// other\n");
  refused(dir, /bigicons\.uc\.js/);
  const plain = as_root(dir, "--no-loader");
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(!existsSync(join(dir, "mozilla.cfg")) && !existsSync(pref_path(dir)));
  const forced = as_root(dir, "--run-existing");
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(readFileSync(pref_path(dir), "utf8"), shipped("autoconfig.js"));
  assert.ok(existsSync(join(dir, "chrome.d", "bigicons.uc.js")));
});

test("--no-loader still needs the folder, and --uninstall takes no other flag", { skip: !namespaces_work }, (t) => {
  refused(without_loader(t, false), /chrome\.d is missing/, "--no-loader");
  refused(without_loader(t), /--uninstall takes no other argument/, "--uninstall", "--no-loader");
});

test("install refuses a pref folder or install folder that is linked or open to group, and a part file that is a link", { skip: !namespaces_work }, (t) => {
  const open_pref = without_loader(t);
  chmodSync(join(open_pref, "defaults", "pref"), 0o775);
  refused(open_pref, /written by group or others/);
  const open_firefox = without_loader(t);
  chmodSync(open_firefox, 0o775);
  refused(open_firefox, /written by group or others/);
  const linked_pref = without_loader(t);
  const elsewhere = make_tmp_dir("desertfox-module-install-", t);
  rmSync(join(linked_pref, "defaults", "pref"), { recursive: true });
  symlinkSync(elsewhere, join(linked_pref, "defaults", "pref"));
  refused(linked_pref, /not a real folder/);
  assert.deepEqual(readdirSync(elsewhere), []);
  const part_link = without_loader(t);
  symlinkSync(join(elsewhere, "target"), join(part_link, ".mozilla.cfg.part"));
  refused(part_link, /not a plain file/);
  assert.deepEqual(readdirSync(elsewhere), []);
});

test("an install cut short at any write step never leaves autoconfig.js naming a missing cfg, and a rerun finishes", { skip: !namespaces_work }, (t) => {
  for (const step of ["desertfox-browser.js", "mozilla.cfg", "autoconfig.js"]) {
    const dir = without_loader(t);
    const result = as_root_with(dir, mv_failing_on(t, step));
    assert.notEqual(result.status, 0, step);
    assert.ok(!existsSync(pref_path(dir)), `${step}: autoconfig.js must come last`);
    if (step === "autoconfig.js") assert.ok(existsSync(join(dir, "mozilla.cfg")));
    else assert.ok(!existsSync(join(dir, "mozilla.cfg")), `${step}: the cfg waits for the module`);
    const rerun = as_root(dir);
    assert.equal(rerun.status, 0, rerun.stderr);
    assert.equal(readFileSync(pref_path(dir), "utf8"), shipped("autoconfig.js"));
    assert.ok(!readdirSync(dir).some((name) => name.endsWith(".part")));
  }
});

test("uninstall removes autoconfig.js, then the cfg, then the module, and only what is ours and unchanged", { skip: !namespaces_work }, (t) => {
  const dir = without_loader(t, false);
  assert.equal(as_root(dir).status, 0);
  const result = as_root(dir, "--uninstall");
  assert.equal(result.status, 0, result.stderr);
  const removed = [...result.stdout.matchAll(/^removed (.*)$/gm)].map((match) => match[1]);
  assert.deepEqual(removed.slice(0, 2), [pref_path(dir), join(dir, "mozilla.cfg")]);
  assert.equal(removed.length, 2 + module_names.length);
  assert.deepEqual(readdirSync(join(dir, "defaults", "pref")), []);
  assert.deepEqual(readdirSync(join(dir, "chrome.d")), []);
  assert.equal(as_root(dir, "--uninstall").status, 0, "a second uninstall is harmless");
});

test("uninstall keeps a changed or foreign loader, and keeps ours while other scripts remain in chrome.d", { skip: !namespaces_work }, (t) => {
  const edited = without_loader(t);
  assert.equal(as_root(edited).status, 0);
  writeFileSync(join(edited, "mozilla.cfg"), shipped("mozilla.cfg") + "// mine\n");
  assert.match(as_root(edited, "--uninstall").stdout, /kept the loader files/);
  assert.ok(existsSync(pref_path(edited)) && existsSync(join(edited, "mozilla.cfg")));
  assert.deepEqual(readdirSync(join(edited, "chrome.d")), []);

  const foreign = make_firefox(t);
  assert.equal(as_root(foreign).status, 0);
  assert.equal(as_root(foreign, "--uninstall").status, 0);
  assert.equal(readFileSync(join(foreign, "mozilla.cfg"), "utf8"), foreign_cfg);
  assert.equal(readFileSync(pref_path(foreign), "utf8"), pref_text());

  const shared = without_loader(t);
  writeFileSync(join(shared, "chrome.d", "bigicons.uc.js"), "// other\n");
  assert.equal(as_root(shared, "--run-existing").status, 0);
  const kept = as_root(shared, "--uninstall");
  assert.match(kept.stdout, /kept the loader: other scripts.*bigicons\.uc\.js/);
  assert.ok(existsSync(pref_path(shared)));
  assert.deepEqual(readdirSync(join(shared, "chrome.d")), ["bigicons.uc.js"]);
  rmSync(join(shared, "chrome.d", "bigicons.uc.js"));
  assert.equal(as_root(shared, "--uninstall").status, 0);
  assert.ok(!existsSync(pref_path(shared)) && !existsSync(join(shared, "mozilla.cfg")));
});

test("uninstall removes the module even when defaults/pref is a link, and keeps the loader files it cannot check", { skip: !namespaces_work }, (t) => {
  const dir = make_firefox(t);
  assert.equal(as_root(dir).status, 0);
  const real = make_tmp_dir("desertfox-module-install-", t);
  rmSync(join(dir, "defaults", "pref"), { recursive: true });
  symlinkSync(real, join(dir, "defaults", "pref"));
  writeFileSync(join(real, "autoconfig.js"), shipped("autoconfig.js"));
  writeFileSync(join(dir, "mozilla.cfg"), shipped("mozilla.cfg"));
  const result = as_root(dir, "--uninstall");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(join(dir, "chrome.d")), []);
  assert.ok(existsSync(join(real, "autoconfig.js")) && existsSync(join(dir, "mozilla.cfg")));
});

test("a pref line with no newline at the end of its file is still read", { skip: !namespaces_work }, (t) => {
  refused(make_firefox(t, { prefs: { "autoconfig.js": pref_text(), "zz.js": 'pref("general.config.sandbox_enabled", true);' } }), /different values/);
});

test("uninstall takes autoconfig.js away when its cfg is gone, even with other scripts in chrome.d", { skip: !namespaces_work }, (t) => {
  const dir = without_loader(t);
  writeFileSync(join(dir, "chrome.d", "bigicons.uc.js"), "// other\n");
  assert.equal(as_root(dir, "--run-existing").status, 0);
  rmSync(join(dir, "mozilla.cfg"));
  assert.equal(as_root(dir, "--uninstall").status, 0);
  assert.ok(!existsSync(pref_path(dir)));
});
