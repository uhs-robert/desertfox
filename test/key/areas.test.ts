import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { make_tmp_dir } from "../support/tmp_dir.ts";

// The .mjs modules carry no types, so they load through a dynamic import.
const areas_module_path = join(import.meta.dirname, "areas.mjs");
const { area_names, area_rules, areas_of_file, decision_of_path, read_piece_areas, rules_of_file, select_pieces, select_pieces_for_diff } = await import(areas_module_path);

const repo_dir = join(import.meta.dirname, "..", "..");
const tracked_files: string[] = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", cwd: repo_dir }).split("\0").filter(Boolean);
const src_files = tracked_files.filter((path) => path.startsWith("src/"));
const pieces: Map<string, string[]> = read_piece_areas();
const every_piece = [...pieces.keys()];
const selected_by = (...paths: string[]): string[] => select_pieces(paths, pieces).pieces;

const all_type_names = (clause: string): boolean => /^\{[^}]*\}$/.test(clause) && clause.slice(1, -1).split(",").every((name) => !name.trim() || /^type\s/.test(name.trim()));

// The repo files that a file loads at run time. Type-only imports are erased.
function direct_imports(path: string): string[] {
  const imports = readFileSync(join(repo_dir, path), "utf8").matchAll(/\b(?:import|export)\s+(?!type\b)([^;"'`()]*?)\s*\bfrom\s*"(\.{1,2}\/[^"]+)"|\bimport\s*\(?\s*"(\.{1,2}\/[^"]+)"|\bnew URL\(\s*"(\.{1,2}\/[^"]+)"/g);
  return [...imports]
    .filter((match) => !all_type_names((match[1] ?? "").trim()))
    .map((match) => relative(repo_dir, join(repo_dir, dirname(path), (match[2] ?? match[3] ?? match[4])!)))
    .filter((imported) => existsSync(join(repo_dir, imported)));
}

function imports_of(path: string, seen = new Set<string>()): Set<string> {
  for (const imported of direct_imports(path)) {
    if (seen.has(imported)) continue;
    seen.add(imported);
    if (/\.(ts|mjs)$/.test(imported)) imports_of(imported, seen);
  }
  return seen;
}

test("every src file matches an area rule", () => {
  const unplaced = src_files.filter((path) => areas_of_file(path) === null);
  assert.deepEqual(unplaced, [], "add a glob to area_rules in test/key/areas.mjs for each of these files");
});

test("every rule names known areas", () => {
  for (const rule of area_rules) for (const area of rule.areas) assert.ok(area_names.includes(area), `unknown area ${area}`);
});

test("every piece exports a non-empty list of known areas",  () => {
  const piece_areas: Map<string, string[]> = read_piece_areas();
  assert.ok(piece_areas.size > 0);
  for (const [name, areas] of piece_areas) {
    assert.ok(Array.isArray(areas) && areas.length > 0, `${name} must export a non-empty areas`);
    for (const area of areas) assert.ok(area_names.includes(area), `${name} lists unknown area ${area}`);
  }
});

test("every area has a rule and a piece", () => {
  const piece_areas: Map<string, string[]> = read_piece_areas();
  for (const area of area_names) {
    assert.ok(src_files.some((path) => areas_of_file(path)?.includes(area) && areas_of_file(path).length < area_names.length), `no rule besides the shared one names ${area}`);
    assert.ok([...piece_areas.values()].some((areas) => areas.includes(area)), `no piece lists ${area}`);
  }
});

test("a shared file selects every piece, a docs file none, a missing src change none", () => {
  const piece_areas: Map<string, string[]> = read_piece_areas();
  assert.equal(select_pieces(["src/background/main.ts"], piece_areas).pieces.length, piece_areas.size);
  assert.deepEqual(select_pieces(["src/help/README.md"], piece_areas).pieces, []);
  assert.deepEqual(select_pieces(["docs/design.md"], piece_areas).pieces, []);
  assert.deepEqual(select_pieces_for_diff(["src/shared/page_base.css", "src/ui_styles/reticle/panels.css", "src/help/README.md"], piece_areas).pieces, []);
  assert.deepEqual(select_pieces_for_diff(["src/help/sidebar.css"], piece_areas).pieces, []);
  assert.ok(select_pieces_for_diff(["src/help/sidebar.css", "src/shared/hints/labels.ts"], piece_areas).pieces.includes("p14_help_sidebar"));
  assert.equal(select_pieces_for_diff(["src/shared/page_base.css", "src/shared/hints/labels.ts"], piece_areas).pieces.length, piece_areas.size);
  assert.ok(select_pieces_for_diff(["test/key/fixtures/addon_pages/csp.css"], piece_areas).pieces.length === piece_areas.size);
  assert.deepEqual(areas_of_file("src/shared/whichkey/style.ts"), ["whichkey", "module", "keys", "tabs", "hints", "caret", "cmdline"]);
  for (const path of ["src/ui_styles/reticle/fonts/Jura-Variable.woff2", "src/ui_styles/reticle/fonts/ShareTechMono-Regular.ttf"]) assert.deepEqual(selected_by(path), every_piece, path);
  assert.ok(select_pieces(["src/shared/hints/labels.ts"], piece_areas).pieces.includes("p5_hints"));
  assert.equal(select_pieces(["src/manifest.json"], piece_areas).pieces.length, piece_areas.size);
  assert.equal(select_pieces(["test/key/harness.mjs"], piece_areas).pieces.length, piece_areas.size);
  for (const path of ["host/desertfox-host", "host/install.sh"]) assert.ok(select_pieces([path], piece_areas).pieces.includes("p34_firefox_pages"), path);
  for (const path of ["tools/build.mjs", "tools/write_commands_json.mjs", "tools/render_docs.ts"]) assert.equal(select_pieces([path], piece_areas).pieces.length, piece_areas.size);
  assert.deepEqual(select_pieces(["test/key/p7_caret.mjs"], piece_areas).pieces, ["p7_caret"]);
});

test("every tracked file has a decision", () => {
  const undecided = tracked_files.filter((path) => decision_of_path(path, pieces).kind === "uncovered");
  assert.deepEqual(undecided, [], "these files run every piece because no table in test/key/areas.mjs names them: add each to area_rules, no_effect_globs or harness_globs");
});

test("a path that no table names selects every piece, beside any other change", () => {
  for (const path of ["new_folder/x.ts", "new_at_root.json", "tools/new_tool.mjs", "test/support/new_helper.ts", "test/fixtures/new_page.mjs", "host/new-host", "src/new_folder/x.ts"]) {
    assert.deepEqual(selected_by(path), every_piece, path);
    assert.deepEqual(selected_by("docs/design.md", path, "test/key/p7_caret.mjs"), every_piece, path);
  }
  assert.deepEqual(select_pieces(["new_at_root.json"], pieces).uncovered, ["new_at_root.json"]);
});

test("a deleted or renamed file selects by its old path", () => {
  for (const path of ["test/key/p999_deleted.mjs", "test/key/deleted_helper.mjs", "deleted_at_root.sh"]) assert.deepEqual(selected_by(path), every_piece, path);
  assert.deepEqual(selected_by("src/content/caret/deleted.ts"), selected_by("src/content/caret/main.ts"));
});

test("a path that cannot affect a key test selects nothing", () => {
  const no_effect = [
    "AGENTS.md", "README.md", "LICENSE", "docs/design.md", "docs/keymap.md", "docs/images/hints.png", "amo/metadata.json", ".plans/desertfox/x.md", ".logs/x.txt", "test/key/README.md", "browser_module/README.md", "src/help/README.md",
    ".github/workflows/x.yml", ".claude/pre-merge", "eslint.config.mjs",
    "test/key/areas.test.ts", "test/background/x.test.ts", "test/background/fakes.ts", "test/support/stub_send.ts", "host/test_host.py",
    "test/key/demo.mjs", "test/key/flakes.mjs", "test/key/lifecycle_probe.mjs", "tools/build_themes.ts", "themes/nord.toml", "tools/owner_test/cli.ts", "tools/measure/bench.mjs",
  ];
  for (const path of no_effect) assert.deepEqual(selected_by(path), [], path);
  assert.deepEqual(selected_by(), []);
});

test("the test machinery, the build inputs and the module files select every piece", () => {
  const machinery = ["worker", "shards", "stall_capture", "firefox_internals", "native_click", "drag_pages", "popup_pages", "hybrid_pages", "harness", "run", "session", "areas"].map((name) => `test/key/${name}.mjs`);
  const build_inputs = ["package.json", "package-lock.json", "tsconfig.json", "justfile", "tools/build.mjs", "tools/grey_svg.mjs", "docs/search_engines.md", "docs/images/desertfox-keycap.svg", "examples/engines.toml", "themes/NOTICE.md"];
  const others = ["test/key/vendor/Sortable.min.js", "test/key/piece_seconds.json", "test/key/new_helper.mjs", "test/fixtures/pane_page.mjs", "test/support/tmp_dir.ts", "host/desertfox", "host/desertfox-bridge"];
  const module_files = tracked_files.filter((path) => path.startsWith("browser_module/") && !path.endsWith("README.md"));
  for (const path of [...machinery, ...build_inputs, ...others, ...module_files]) assert.deepEqual(selected_by(path), every_piece, path);
});

test("the code that every key press, setting, bundle or scroll passes through selects every piece", () => {
  const paths = ["shared/keys/default_keymap", "shared/keymap", "shared/prefix_tree", "background/compile", "background/keymap_merge", "shared/settings_table", "shared/settings_schema", "shared/default_settings", "commands/settings", "background/bundle_loader", "background/command_modules", "shared/bundles", "shared/registry/check_args", "content/handlers/scroll", "shared/browser_module_protocol", "shared/config/storage_keys", "shared/storage_watch", "shared/match_pattern", "background/config_store", "background/config_reload", "shared/config/config_load", "background/native_client", "shared/native_host", "commands/open_target", "shared/url_build", "shared/score", "background/list_keys", "content/lib/visible", "content/lib/entry", "shared/config_build/resolve_binding", "shared/registry/parse_binding", "shared/theme/roles", "background/page_ready", "background/engine_keys_file"];
  for (const path of paths) assert.deepEqual(selected_by(`src/${path}.ts`), every_piece, path);
});

test("a change to the module's extension code selects every piece that uses the module", () => {
  const uses_module = every_piece.filter((name) => /"\.\/(?:browser_module_steps|firefox_copy)\.mjs"|desertfox\.browser_module|desertfox_browser_module/.test(readFileSync(join(import.meta.dirname, `${name}.mjs`), "utf8")));
  assert.ok(uses_module.length > 50);
  const module_src = src_files.filter((path) => areas_of_file(path)?.includes("module") && areas_of_file(path).includes("tabs"));
  for (const path of src_files) if (/\/(browser_module[^/]*|locked_shim|firefox_pages|find_line)\.ts$/.test(path) || ["src/commands/sidebar.ts", "src/commands/popup.ts"].includes(path)) assert.ok(module_src.includes(path), `${path} lacks the module area`);
  for (const path of module_src.filter((path) => path !== "src/background/cmdline_panel.ts")) {
    const chosen = selected_by(path);
    assert.deepEqual(uses_module.filter((name) => !chosen.includes(name)), [], `${path} misses these pieces: add "module" to their areas`);
  }
});

test("the first rule of a file covers the areas of every later rule that names it", () => {
  for (const path of src_files) {
    const [first, ...later] = rules_of_file(path);
    if (!first || path.endsWith("README.md")) continue;
    const lost = later.flatMap((rule: { areas: string[] }) => rule.areas).filter((area: string) => !first.areas.includes(area));
    assert.deepEqual(lost, [], `${path} loses these areas of a later rule`);
  }
});

test("a file selects the pieces that a narrower rule missed", () => {
  const owners: Record<string, string[]> = {
    "commands/find": ["p11_find", "p7_caret", "p9_registers", "p1_cmdline", "p0_bundles", "p22_insert_keys"],
    "commands/caret": ["p7_caret", "p0_bundles"],
    "commands/visual": ["p7_caret"],
    "commands/help": ["p13_help_page", "p4_whichkey"],
    "commands/cmdline": ["p1_cmdline"],
    "commands/hint": ["p5_hints", "p0_bundles"],
    "commands/open": ["p31_omnibox", "p8_engines", "p9_completion", "p9_macros"],
    "commands/engine": ["p13_help_page", "p9_completion"],
    "content/next_page/main": ["p44_item_rows", "p49_item_mode"],
    "content/caret/main": ["p11_find", "p6_frames", "p9_registers"],
    "content/caret/start_point": ["p11_find"],
    "content/lib/field_writer": ["p5_hints", "p55_text_hints"],
    "content/ui/main": ["p29_media_mode", "p57_normal_once"],
    "content/gate": ["p57_normal_once"],
    "shared/theme/roles": ["p4_whichkey", "p5_hints", "p54_browser_module_bar"],
    "shared/copy/copy_text": ["p5_hints", "p13_help_page"],
    "shared/copy/strip_tracking": ["p3_tab_keys", "p54_browser_module_page_yanks"],
    "background/chrome_hints": ["p54_browser_module_devtools"],
    "background/cmdline_panel": ["p54_browser_module_devtools"],
    "background/toolbar": ["p0_config_reload"],
  };
  for (const [file, names] of Object.entries(owners)) {
    const chosen = selected_by(`src/${file}.ts`);
    assert.deepEqual(names.filter((name) => !chosen.includes(name)), [], `src/${file}.ts misses these pieces`);
  }
});

// An imported file that selects less than its importer on purpose: `"<imported> <- <importer>"` and the reason.
const importer_exceptions: Record<string, string> = {
  "src/background/last_tab.ts <- src/background/browser_module_close.ts": "of the pieces that use the module, only those that close tabs reach the rule, and the areas of last_tab.ts select them",
  "src/background/close_batches.ts <- src/background/browser_module_close.ts": "of the pieces that use the module, only those that close tabs reach the redo clear, and the areas of close_batches.ts select them",
  "src/shared/vim_session/key_loop.ts <- src/background/macro_recorder.ts": "the recorder reads only the list of vim command ids, which no which-key piece reaches",
  "src/shared/vim_session/vim_insert_record.ts <- src/background/macro_recorder.ts": "the recorder reads only the name of the click key, which no which-key piece presses",
  "src/shared/vim_session/vim_macro.ts <- src/background/macro_recorder.ts": "the recorder joins vim.keys steps with it, which no which-key piece records",
};

test("a src file selects every piece that a file importing it selects", () => {
  const chosen_by = new Map(src_files.map((path) => [path, new Set(selected_by(path))]));
  // A file that every piece runs, such as main.ts, imports each area's code, so it demands nothing itself.
  const is_hub = (path: string): boolean => chosen_by.get(path)!.size === every_piece.length;
  const importers = new Map<string, string[]>(src_files.map((path) => [path, []]));
  for (const importer of src_files.filter((path) => path.endsWith(".ts"))) for (const imported of direct_imports(importer)) importers.get(imported)?.push(importer);
  // The importers that are no hub. Where all are hubs, the files that import those hubs, and so on up.
  const demanding = (path: string): string[] => {
    const direct = importers.get(path)!;
    const hubs = new Set(direct.filter(is_hub));
    if (hubs.size < direct.length) return direct.filter((importer) => !is_hub(importer));
    const found = new Set<string>();
    for (const hub of hubs) for (const importer of importers.get(hub)!) (is_hub(importer) ? hubs : found).add(importer);
    return [...found];
  };
  const gaps = new Set<string>();
  for (const path of src_files) {
    const chosen = chosen_by.get(path)!;
    for (const importer of demanding(path)) if ([...chosen_by.get(importer)!].some((name) => !chosen.has(name))) gaps.add(`${path} <- ${importer}`);
  }
  assert.deepEqual([...gaps].sort(), Object.keys(importer_exceptions).sort(), "give the imported file the areas of its importer, or name the pair in importer_exceptions with the reason");
});

test("a file that a piece imports, through any depth, selects that piece", () => {
  for (const name of every_piece) {
    for (const path of imports_of(`test/key/${name}.mjs`)) assert.ok(selected_by(path).includes(name), `${path} misses ${name}, which imports it`);
  }
  assert.ok(imports_of("test/key/p55_page_hints.mjs").has("test/key/rdp.mjs"), "an import two steps down counts");
});

test("a file that the run or the build imports selects every piece", () => {
  for (const root of ["test/key/run.mjs", "test/key/worker.mjs", "test/key/harness.mjs", "tools/build.mjs"]) {
    const imported = [...imports_of(root)];
    assert.ok(imported.length > 0, root);
    for (const path of imported) assert.deepEqual(selected_by(path), every_piece, `${path}, imported by ${root}`);
  }
});

test("a file that the build reads by path selects every piece", () => {
  const build_text = readFileSync(join(repo_dir, "tools/build.mjs"), "utf8");
  const folders = ["", ...[...build_text.matchAll(/`([\w./-]+\/)\$\{/g)].map((match) => match[1]!)];
  const literals = [...build_text.matchAll(/["'`]([\w./-]+\.\w+)["'`]/g)].map((match) => match[1]!);
  const read = new Set(folders.flatMap((folder) => literals.map((literal) => folder + literal)).filter((path) => tracked_files.includes(path) && !path.endsWith(".ts")));
  for (const path of ["src/icons/desertfox.svg", "src/help/home.html", "src/newtab/fonts/OFL-DSEG.txt", "themes/NOTICE.md", "docs/search_engines.md"]) assert.ok(read.has(path), `the scan of build.mjs misses ${path}`);
  for (const path of [...read, "src/icons/deleted.svg"]) assert.deepEqual(selected_by(path), every_piece, path);
});

test("every test/key file but the pieces and a fixed list selects every piece, as runs read some by path", () => {
  const no_effect = new Set(["README.md", "demo.mjs", "demo_band.mjs", "demo_beats.mjs", "demo_board.mjs", "demo_fixtures.mjs", "demo_scenes.mjs", "demo_take.mjs", "demo_trim.mjs", "flakes.mjs", "lifecycle_probe.mjs"].map((name) => `test/key/${name}`));
  const machinery = tracked_files.filter((path) => path.startsWith("test/key/") && !no_effect.has(path) && !path.endsWith(".test.ts") && decision_of_path(path, pieces).kind !== "piece");
  for (const path of ["user.js", "keyboard.py", "us.xkb", "launch_firefox.sh", "chrome_throws.js", "config/settings.toml"]) assert.ok(machinery.includes(`test/key/${path}`), path);
  for (const path of machinery) assert.deepEqual(selected_by(path), every_piece, path);
});

test("a piece with no readable areas runs on any product change", () => {
  const unreadable = new Map([["p1_unreadable", []], ["p2_hints", ["hints"]]]);
  assert.deepEqual(select_pieces(["src/newtab/main.ts"], unreadable).pieces, ["p1_unreadable"]);
  assert.deepEqual(select_pieces(["docs/design.md"], unreadable).pieces, []);
});

// A repo with this areas.mjs, two pieces, a base branch `main` and a checked-out branch `work`.
function piece_repo(t: TestContext) {
  const dir = make_tmp_dir("desertfox-areas-", t);
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...outer_env } = process.env;
  const env = { ...outer_env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  const git = (...args: string[]): void => void execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, env, stdio: "pipe" });
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const commit = (message: string): void => (git("add", "-A"), git("commit", "-qm", message));
  const run = (args: string[], script = join(dir, "test/key/areas.mjs"), cwd = dir) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: "utf8" });
    return { status, stderr, chosen: stdout.trim() };
  };
  write("test/key/p1_hints.mjs", 'export const areas = ["hints"];\n');
  write("test/key/p2_newtab.mjs", 'export const areas = ["newtab"];\n');
  copyFileSync(areas_module_path, join(dir, "test/key/areas.mjs"));
  write(".gitignore", "ignored/\n");
  write("docs/a.md", "a\n");
  write("src/newtab/old.ts", "const a = 1;\nconst b = 2;\nconst c = 3;\n");
  git("init", "-q", "-b", "main");
  commit("base");
  git("checkout", "-qb", "work");
  return { dir, git, write, commit, run };
}
const BOTH = "p1_hints,p2_newtab";

test("the selection sees commits, the index, the working tree and new files", (t) => {
  const { git, write, commit, run } = piece_repo(t);
  assert.deepEqual([run(["main"]).status, run(["main"]).chosen], [0, ""]);
  write("docs/a.md", "b\n");
  write("ignored/x.txt", "");
  assert.deepEqual([run(["main"]).status, run(["main"]).chosen], [0, ""]);
  write("src/newtab/new.ts", "");
  assert.equal(run(["main"]).chosen, "p2_newtab", "a new file");
  assert.equal(run(["main"], undefined, join(import.meta.dirname, "..")).chosen, "p2_newtab", "from another folder");
  git("add", "-A");
  assert.equal(run(["main"]).chosen, "p2_newtab", "a staged file");
  commit("new file");
  assert.equal(run(["main"]).chosen, "p2_newtab", "a committed file");
  assert.equal(run(["main", "HEAD"]).chosen, "p2_newtab", "with head");
  write("src/content/hints/x.ts", "");
  assert.equal(run(["main"]).chosen, BOTH, "a commit and a new file");
  assert.equal(run(["main", "work"]).chosen, BOTH, "with head, the dirty tree the run tests counts too");
});

test("a new file anywhere, under any name, selects", (t) => {
  for (const path of ["at_root.toml", "test/fixtures/page.mjs", "test/support/helper.ts", "docs_\u00e9/x.ts"]) {
    const { write, commit, run } = piece_repo(t);
    write(path, "");
    assert.equal(run(["main"]).chosen, BOTH, path);
    commit("new file");
    assert.equal(run(["main"]).chosen, BOTH, `${path}, committed`);
  }
});

test("a name that git would quote keeps its rule", (t) => {
  const { write, commit, run } = piece_repo(t);
  write("src/newtab/\u00e9.ts", "");
  assert.equal(run(["main"]).chosen, "p2_newtab");
  commit("new file");
  assert.equal(run(["main"]).chosen, "p2_newtab");
});

test("a rename or a deletion selects by the old path", (t) => {
  const moved = piece_repo(t);
  moved.git("mv", "src/newtab/old.ts", "docs/old.ts");
  assert.equal(moved.run(["main"]).chosen, "p2_newtab", "staged rename");
  moved.commit("move");
  assert.equal(moved.run(["main"]).chosen, "p2_newtab", "committed rename");
  const untracked = piece_repo(t);
  renameSync(join(untracked.dir, "src/newtab/old.ts"), join(untracked.dir, "docs/old.ts"));
  assert.equal(untracked.run(["main"]).chosen, "p2_newtab", "unstaged rename");
  const deleted = piece_repo(t);
  deleted.git("rm", "-q", "test/key/p2_newtab.mjs");
  assert.equal(deleted.run(["main"]).chosen, "p1_hints", "deleted piece runs every piece left");
});

test("only the changes since the merge base count", (t) => {
  const { git, write, commit, run } = piece_repo(t);
  git("checkout", "-q", "main");
  write("src/content/hints/on_main.ts", "");
  commit("on main");
  git("checkout", "-q", "work");
  write("src/newtab/on_work.ts", "");
  commit("on work");
  assert.equal(run(["main"]).chosen, "p2_newtab");
});

test("a git failure stops the run with an error and no choice", (t) => {
  const { git, run } = piece_repo(t);
  git("checkout", "-q", "--orphan", "unrelated");
  git("commit", "-qm", "unrelated");
  for (const args of [["main"], ["no_such_base"], [""], ["work", "no_such_head"]]) {
    const { status, chosen, stderr } = run(args);
    assert.notEqual(status, 0, args.join());
    assert.equal(chosen, "");
    assert.notEqual(stderr, "");
  }
});

test("a head that is not checked out is refused", (t) => {
  const { git, write, commit, run } = piece_repo(t);
  write("src/newtab/new.ts", "");
  commit("on work");
  git("checkout", "-q", "main");
  const { status, chosen, stderr } = run(["main", "work"]);
  assert.notEqual(status, 0);
  assert.equal(chosen, "");
  assert.match(stderr, /not at work/);
  git("checkout", "-q", "work");
  assert.equal(run(["main", "work"]).chosen, "p2_newtab");
});

test("a script path through a symlink still selects", (t) => {
  const { dir, write, run } = piece_repo(t);
  write("src/newtab/new.ts", "");
  const link = join(make_tmp_dir("desertfox-areas-link-", t), "repo");
  symlinkSync(dir, link);
  assert.equal(run(["main"], join(link, "test/key/areas.mjs")).chosen, "p2_newtab");
});
