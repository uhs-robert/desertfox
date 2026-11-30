import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
// @ts-expect-error The key test rig is plain JavaScript without types.
import { loader_for_test_copy } from "../key/firefox_copy.mjs";

const loader_dir = new URL("../../browser_module/loader/", import.meta.url);
const cfg_text = readFileSync(new URL("mozilla.cfg", loader_dir), "utf8");
const autoconfig_text = readFileSync(new URL("autoconfig.js", loader_dir), "utf8");
const install_text = readFileSync(new URL("../../browser_module/install.sh", import.meta.url), "utf8");

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

interface FakeFileOptions {
  link?: boolean;
  regular?: boolean;
  mode?: number;
  browser_writable?: boolean;
}

// The slice of nsIFile the loader reads.
class FakeFile {
  leafName: string;
  entries: FakeFile[] = [];
  options: Required<FakeFileOptions>;
  constructor(leaf_name: string, options: FakeFileOptions = {}) {
    this.leafName = leaf_name;
    this.options = { link: false, regular: true, mode: 0o644, browser_writable: false, ...options };
  }
  isSymlink = () => this.options.link;
  isFile = () => this.options.regular;
  isDirectory = () => !this.options.regular;
  exists = () => true;
  isWritable = () => this.options.browser_writable;
  get permissions() {
    return this.options.mode;
  }
  get directoryEntries() {
    return this.entries.map((entry) => ({ QueryInterface: () => entry }));
  }
  QueryInterface = () => this;
}

function folder(options: FakeFileOptions = {}, ...files: FakeFile[]) {
  const dir = new FakeFile("chrome.d", { regular: false, mode: 0o755, ...options });
  dir.entries = files;
  return dir;
}

function run_loader(dir: FakeFile | null, { text = cfg_text, failing = new Set<string>(), observer_throws = false } = {}) {
  const loaded: { name: string; target: unknown }[] = [];
  const errors: string[] = [];
  let observer: ((win: unknown) => void) | undefined;
  const file_by_url = new Map<string, FakeFile>();
  const sandbox = {
    Components: { interfaces: { nsIFile: "nsIFile" }, utils: { reportError: (message: string) => errors.push(message) } },
    Services: {
      obs: {
        addObserver: (callback: (win: unknown) => void) => {
          if (observer_throws) throw new Error("no observer service");
          observer = callback;
        },
      },
      dirsvc: {
        get: () => {
          if (dir === null) throw new Error("no GreD");
          return Object.assign(dir, { append: () => {} });
        },
      },
      io: { newFileURI: (file: FakeFile) => ({ spec: (file_by_url.set(`file:///${file.leafName}`, file), `file:///${file.leafName}`) }) },
      scriptloader: {
        loadSubScriptWithOptions: (url: string, options: { target: unknown }) => {
          const name = file_by_url.get(url)!.leafName;
          if (failing.has(name)) throw new Error(`boom ${name}`);
          loaded.push({ name, target: options.target });
        },
      },
    },
  };
  vm.runInNewContext(text, sandbox);
  const open_window = (href = "chrome://browser/content/browser.xhtml") => {
    const win = { location: { href } };
    observer?.(win);
    return win;
  };
  return { loaded, errors, open_window, has_observer: () => observer !== undefined };
}

test("it loads the regular .js files in name order into each window once, and ignores other names", () => {
  const dir = folder({}, new FakeFile("b.js"), new FakeFile("a.js"), new FakeFile("c.txt"), new FakeFile(".d.js.part"), new FakeFile("B.js"));
  const run = run_loader(dir);
  const first = run.open_window();
  const second = run.open_window();
  assert.deepEqual(run.loaded.map((entry) => entry.name), ["B.js", "a.js", "b.js", "B.js", "a.js", "b.js"]);
  assert.equal(run.loaded[0]!.target, first);
  assert.equal(run.loaded[3]!.target, second);
  assert.deepEqual(run.errors, []);
});

test("it ignores a window that is not the browser window", () => {
  const run = run_loader(folder({}, new FakeFile("a.js")));
  run.open_window("chrome://browser/content/places/places.xhtml");
  assert.deepEqual(run.loaded, []);
});

test("it skips a link, a non-file, a group or other writable file and a browser-writable file, and logs each once", () => {
  const dir = folder(
    {},
    new FakeFile("1-link.js", { link: true }),
    new FakeFile("2-dir.js", { regular: false }),
    new FakeFile("3-group.js", { mode: 0o664 }),
    new FakeFile("4-other.js", { mode: 0o646 }),
    new FakeFile("5-browser.js", { browser_writable: true }),
    new FakeFile("6-fine.js", { mode: 0o444 }),
  );
  const run = run_loader(dir);
  run.open_window();
  run.open_window();
  assert.deepEqual(run.loaded.map((entry) => entry.name), ["6-fine.js", "6-fine.js"]);
  assert.equal(run.errors.length, 5);
  assert.match(run.errors.join("\n"), /1-link\.js: it is a link/);
  assert.match(run.errors.join("\n"), /5-browser\.js: it can be written by the browser user/);
});

test("a file that throws at load does not stop the next, and the loader never throws", () => {
  const run = run_loader(folder({}, new FakeFile("a.js"), new FakeFile("b.js"), new FakeFile("c.js")), { failing: new Set(["b.js"]) });
  assert.doesNotThrow(() => run.open_window());
  assert.deepEqual(run.loaded.map((entry) => entry.name), ["a.js", "c.js"]);
  assert.match(run.errors.join("\n"), /b\.js failed to load/);
});

test("it loads nothing and logs once when the folder is a link, not a folder, group writable, other writable or browser writable", () => {
  const reasons: [FakeFileOptions, RegExp][] = [
    [{ link: true }, /is a link/],
    [{ regular: true }, /is not a folder/],
    [{ mode: 0o775 }, /group or others/],
    [{ mode: 0o757 }, /group or others/],
    [{ browser_writable: true }, /browser user/],
  ];
  for (const [options, reason] of reasons) {
    const run = run_loader(folder(options, new FakeFile("a.js")));
    run.open_window();
    run.open_window();
    assert.deepEqual(run.loaded, [], String(reason));
    assert.equal(run.errors.length, 1, String(reason));
    assert.match(run.errors[0]!, reason);
  }
});

test("a missing folder loads nothing and logs once", () => {
  const dir = folder();
  dir.exists = () => false;
  const run = run_loader(dir);
  run.open_window();
  run.open_window();
  assert.deepEqual(run.loaded, []);
  assert.equal(run.errors.length, 1);
  assert.match(run.errors[0]!, /is missing/);
});

test("a dangling link counts as a link, not as a missing folder", () => {
  const dir = folder({ link: true });
  dir.exists = () => false;
  const run = run_loader(dir);
  run.open_window();
  assert.match(run.errors[0]!, /is a link/);
});

test("a failure in Firefox's services never throws out of the cfg or the window start", () => {
  assert.doesNotThrow(() => run_loader(folder(), { observer_throws: true }));
  const run = run_loader(null);
  assert.doesNotThrow(() => run.open_window());
  assert.match(run.errors.join("\n"), /window start failed/);
});

test("the key test's copy skips only the browser-writable check", () => {
  const dir = folder({ browser_writable: true }, new FakeFile("a.js", { browser_writable: true }), new FakeFile("b.js", { browser_writable: true, mode: 0o664 }), new FakeFile("c.js", { link: true, browser_writable: true }));
  const run = run_loader(dir, { text: loader_for_test_copy(cfg_text) });
  run.open_window();
  assert.deepEqual(run.loaded.map((entry) => entry.name), ["a.js"]);
  assert.equal(cfg_text.split("\n").filter((line) => line.endsWith("// loader-test: browser-writable check")).length, 1);
  assert.throws(() => loader_for_test_copy("// no marked line\n"), /marked/);
});

test("the shipped files carry the marker and the three prefs, and their hashes are in install.sh's list", () => {
  assert.equal(cfg_text.split("\n")[1], "// desertfox-loader v1");
  assert.equal(autoconfig_text.split("\n")[0], "// desertfox-loader v1");
  for (const pref of ['pref("general.config.filename", "mozilla.cfg");', 'pref("general.config.obscure_value", 0);', 'pref("general.config.sandbox_enabled", false);']) assert.ok(autoconfig_text.includes(pref), pref);
  assert.match(install_text, new RegExp(`^shipped_cfg_sha256=\\(.*${sha256(cfg_text)}.*\\)$`, "m"));
  assert.match(install_text, new RegExp(`^shipped_autoconfig_sha256=\\(.*${sha256(autoconfig_text)}.*\\)$`, "m"));
});

test("the shipped loader reads no pref and evaluates nothing", () => {
  assert.doesNotMatch(cfg_text, /getBoolPref|getCharPref|getIntPref|Services\.prefs|\beval\b|new Function|fetch\(|XMLHttpRequest/);
});
