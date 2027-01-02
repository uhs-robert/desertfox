// A key-test session works just as well with a compositor that opens an X11 display, and the damage shows only on a desktop
// that lost a lock file in /tmp. So nothing but these tests notices when the protection goes missing.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";

const { hyprland_entry_config } = await import(join(import.meta.dirname, "session.mjs"));
const repo_dir = join(import.meta.dirname, "..", "..");
// Mounts too, because a system can allow the namespaces and still refuse the mounts that no-x11.sh makes in them.
const has_user_namespaces = spawnSync("unshare", ["--user", "--map-current-user", "--keep-caps", "--mount", "--net", "sh", "-c", "mount -t tmpfs tmpfs /mnt"]).status === 0;

test("no-x11.sh hides Xwayland, the real /tmp and its sockets, and keeps the runtime and config dirs", { skip: has_user_namespaces ? false : "needs unprivileged user namespaces that may mount" }, () => {
  // Directly in /tmp, whatever TMPDIR says, because that is the dir the script replaces.
  const root = mkdtempSync("/tmp/desertfox-no-x11-test-");
  try {
    const runtime_dir = join(root, "runtime");
    const config_dir = join(root, "session", "labwc");
    mkdirSync(runtime_dir);
    mkdirSync(config_dir, { recursive: true });
    writeFileSync(join(config_dir, "rc.xml"), "the config");
    writeFileSync(join(root, "outside"), "");
    // Runs where labwc would, and prints what labwc would find.
    const probe = `
      if [ -x /usr/bin/Xwayland ]; then echo "xwayland: runs"; else echo "xwayland: does not run"; fi
      echo "tmp:" $(ls -A /tmp)
      echo "root:" $(ls -A "${root}")
      echo "config:" $(cat "${config_dir}/rc.xml")
      echo "x11 sockets:" $(grep -c X11-unix /proc/net/unix)
      echo made > "${runtime_dir}/made-inside"`;
    const printed = execFileSync(join(import.meta.dirname, "no-x11.sh"), [runtime_dir, config_dir, "sh", "-c", probe], { encoding: "utf8" });
    assert.deepEqual(printed.trim().split("\n"), [
      "xwayland: does not run",
      `tmp: ${basename(root)}`,
      "root: runtime session",
      "config: the config",
      "x11 sockets: 0",
    ]);
    assert.equal(readFileSync(join(runtime_dir, "made-inside"), "utf8"), "made\n", "the runtime dir is the real one, so clients reach labwc's socket");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The start of a program, in an argument list or as a shell command. A comment or a message that names it is no match.
const start_of = (program: string) => new RegExp(`["'\`]${program}["'\`]\\s*,|^\\s*(?:exec\\s+|env\\s.*\\s)?${program}\\s+-`);
const WRAPPED_LABWC_START = /\[NO_X11_SCRIPT, runtime_dir, labwc_dir, "labwc", "-C", labwc_dir\]/;

function lines_starting(program: string) {
  const code_files = [
    join(repo_dir, "justfile"),
    ...["test/key", "tools"].flatMap((dir) => readdirSync(join(repo_dir, dir), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(?:mjs|js|ts|sh|py)$/.test(file) && !file.endsWith(".test.ts") && !file.includes("node_modules"))
      .map((file) => join(repo_dir, dir, file))),
  ];
  return code_files.flatMap((file) => readFileSync(file, "utf8").split("\n").filter((line) => start_of(program).test(line)).map((line) => ({ file, line: line.trim() })));
}

test("labwc starts only through no-x11.sh", () => {
  const starts = lines_starting("labwc");
  assert.deepEqual(starts.filter(({ line }) => !WRAPPED_LABWC_START.test(line)), [], "every start goes through NO_X11_SCRIPT");
  assert.equal(starts.length, 1, "the session's own start is found, so the search still works");
});

test("Hyprland starts only with the entry config", () => {
  const starts = lines_starting("Hyprland");
  assert.equal(starts.length, 1, `one start, the session's own: ${JSON.stringify(starts)}`);
  assert.match(starts[0]!.line, /^start_child\(\["Hyprland", "--config", hypr_config\],/);
  const session_lines = readFileSync(join(import.meta.dirname, "session.mjs"), "utf8").split("\n").map((line) => line.trim());
  assert.deepEqual(session_lines.filter((line) => /writeFileSync\(hypr_config\b/.test(line)), ["writeFileSync(hypr_config, hypr_entry_text);"]);
  assert.deepEqual(session_lines.filter((line) => /\bhypr_entry_text =/.test(line)), ["const hypr_entry_text = hyprland_entry_config(hypr_main_config);"]);
});

test("the Hyprland entry config turns Xwayland off and holds nothing that could break that line", () => {
  assert.equal(hyprland_entry_config("/tmp/a b/main.lua"), 'hl.config({ xwayland = { enabled = false } })\ndofile("/tmp/a b/main.lua")\n');
  for (const path of ['/tmp/a"b/main.lua', "/tmp/a\\b/main.lua", "/tmp/a\nb/main.lua", "/tmp/a\rb/main.lua"]) assert.throws(() => hyprland_entry_config(path), /would break the Lua file/);
});
