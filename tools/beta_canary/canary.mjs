// The Firefox Beta canary: runs the browser module key tests (p54 to p57) against the current Firefox Beta and reports a break.
//   node tools/beta_canary/canary.mjs run [--dry-run] [--worktree <dir>] [--ref <git ref>] [--pieces <a,b>]
// A run with --pieces or --ref never changes the issue. --dry-run skips only GitHub and the notifications. It still downloads Beta, resets the canary worktree and runs the key tests.
// docs/beta-canary.md says how it is installed and how to read a report. The systemd units sit beside this file.
// Everything that touches the network, git, gh, notify-send or the key test goes through the `deps` of run_canary, so test/tools/beta_canary.test.ts drives each path with stubs.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

export const BETA_URL = "https://download.mozilla.org/?product=firefox-beta-latest-ssl&os=linux64&lang=en-US";
export const KEY_TEST_LOCK = "/tmp/desertfox-key-test.lock";
export const ISSUE_LABEL = "beta-canary";
export const MAIN_BREAK_LABEL = "main-break";
export const ISSUE_TITLE = "Browser module key tests fail on Firefox Beta";
// Stands for a failure that no piece owns (a test Firefox that did not start, a deadline). It reruns every piece.
export const WHOLE_RUN = "(whole run)";
const MODULE_PIECE_FILE = /^p5[4-7]_.*\.mjs$/;
const LOG_KEEP_DAYS = 30;
export const DEFAULT_LOCK_WAIT_S = 7200;
const DEFAULT_REF = "origin/main";

export class SetupError extends Error {}

const repo_dir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const default_cache_dir = () => process.env.BETA_CANARY_CACHE_DIR || join(homedir(), ".cache", "desertfox", "beta-canary");
export const default_state_dir = () => process.env.BETA_CANARY_STATE_DIR || join(homedir(), ".local", "state", "desertfox", "beta-canary");

// The canary worktree sits beside the main checkout, like every worktree of this repo. A worktree's .git file leads to the common git dir, which sits inside the main checkout.
export function default_worktree() {
  const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: repo_dir, encoding: "utf8" });
  const main_checkout = dirname(common.stdout.trim());
  return join(dirname(main_checkout), "desertfox-worktrees", "beta-canary");
}

export function module_piece_names(worktree) {
  return readdirSync(join(worktree, "test", "key")).filter((name) => MODULE_PIECE_FILE.test(name)).map((name) => name.replace(/\.mjs$/, "")).sort();
}

// ---- Beta download and unpack ----

export function beta_version_of(location) {
  const match = /\/releases\/([^/]+)\//.exec(location ?? "");
  if (!match) throw new SetupError(`the Beta download link names no version: ${location}`);
  return match[1];
}

// A HEAD request that does not follow the redirect: the version is in the target address, so a build already in the cache costs no download.
export async function resolve_beta({ fetch_fn = fetch, url = BETA_URL } = {}) {
  let response;
  try {
    response = await fetch_fn(url, { method: "HEAD", redirect: "manual" });
  } catch (error) {
    throw new SetupError(`the Beta link did not answer: ${error.message}`);
  }
  const location = response.headers.get("location");
  if (!location) throw new SetupError(`the Beta link gave status ${response.status} and no redirect`);
  const target = new URL(location, url).href;
  return { version: beta_version_of(target), url: target };
}

// A partial file never has the final name: the download goes to a .part file that is renamed only after the whole body arrived with the announced size.
export async function fetch_beta_tarball({ version, url, cache_dir, fetch_fn = fetch }) {
  mkdirSync(cache_dir, { recursive: true });
  const extension = /\.tar\.[a-z0-9]+$/.exec(new URL(url).pathname)?.[0] ?? ".tar.xz";
  const final_path = join(cache_dir, `firefox-${version}${extension}`);
  if (existsSync(final_path)) return final_path;
  const part_path = `${final_path}.part`;
  try {
    const response = await fetch_fn(url);
    if (!response.ok || !response.body) throw new Error(`status ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(part_path));
    const announced = Number(response.headers.get("content-length"));
    if (announced > 0 && statSync(part_path).size !== announced) throw new Error(`got ${statSync(part_path).size} of ${announced} bytes`);
    renameSync(part_path, final_path);
  } catch (error) {
    rmSync(part_path, { force: true });
    throw new SetupError(`the Beta download failed: ${error.message}`);
  }
  return final_path;
}

// Unpacks into a folder that is new on every run and returns the firefox folder in it. A failed unpack removes the folder and the tarball, so the next run downloads again and no run reads a half-written tree.
export function unpack_beta({ tarball, cache_dir }) {
  const unpack_dir = mkdtempSync(join(cache_dir, "unpack."));
  const result = spawnSync("tar", ["-xf", tarball, "-C", unpack_dir], { encoding: "utf8" });
  const firefox_dir = join(unpack_dir, "firefox");
  if (result.status !== 0 || !existsSync(join(firefox_dir, "firefox"))) {
    rmSync(unpack_dir, { recursive: true, force: true });
    rmSync(tarball, { force: true });
    throw new SetupError(`the Beta unpack failed: ${result.stderr || "no firefox binary in the tarball"}`.trim());
  }
  return { firefox_dir, remove: () => rmSync(unpack_dir, { recursive: true, force: true }) };
}

// Leftovers of a run that was killed: half downloads, unpack folders and tarballs of older builds.
export function sweep_cache(cache_dir, keep_tarball) {
  if (!existsSync(cache_dir)) return;
  for (const name of readdirSync(cache_dir)) {
    const path = join(cache_dir, name);
    if (name.endsWith(".part") || name.startsWith("unpack.")) rmSync(path, { recursive: true, force: true });
    else if (name.startsWith("firefox-") && path !== keep_tarball) rmSync(path, { force: true });
  }
}

// ---- the key-test lock and the worktree ----

const lock_is_free = (lock_path) => spawnSync("flock", ["-n", "-o", lock_path, "true"]).status === 0;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// `just key-test` waits only 900 s for the lock. A scheduled run waits longer, because an agent session may hold the lock for a while.
export async function wait_for_lock({ lock_path = KEY_TEST_LOCK, timeout_ms, poll_ms = 15000, log = () => {}, is_free = lock_is_free }) {
  const deadline = Date.now() + timeout_ms;
  let announced = false;
  while (!is_free(lock_path)) {
    if (Date.now() >= deadline) throw new SetupError(`the key-test lock ${lock_path} stayed busy for ${Math.round(timeout_ms / 1000)} s`);
    if (!announced) log(`waiting for the key-test lock ${lock_path}`);
    announced = true;
    await sleep(poll_ms);
  }
}

// One canary run at a time: a second run would sweep the first one's unpack folder and race on the issue. The holder is a flock child that lives while its stdin stays open, so a killed canary releases the lock.
export async function acquire_run_lock({ lock_path, timeout_ms, poll_ms = 15000, log = () => {} }) {
  const deadline = Date.now() + timeout_ms;
  let announced = false;
  for (;;) {
    const holder = spawn("flock", ["-n", "-o", lock_path, "sh", "-c", "echo held; read _"], { stdio: ["pipe", "pipe", "ignore"] });
    const held = await new Promise((done) => {
      holder.stdout.once("data", () => done(true));
      holder.on("close", () => done(false));
      holder.on("error", () => done(false));
    });
    if (held) {
      return () => {
        holder.stdin.end();
        holder.kill();
      };
    }
    if (Date.now() >= deadline) throw new SetupError(`another canary run held ${lock_path} for ${Math.round(timeout_ms / 1000)} s`);
    if (!announced) log(`waiting for another canary run to finish (${lock_path})`);
    announced = true;
    await sleep(poll_ms);
  }
}

export function prepare_worktree({ worktree, ref }) {
  if (!existsSync(join(worktree, ".git"))) throw new SetupError(`no canary worktree at ${worktree}: run \`just beta-canary-install\``);
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: worktree, encoding: "utf8" });
    if (result.status !== 0) throw new SetupError(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
    return result.stdout.trim();
  };
  git("fetch", "origin");
  git("checkout", "--detach", "--force", ref);
  git("reset", "--hard", ref);
  git("clean", "-fd");
  return git("rev-parse", "--short", "HEAD");
}

// `just key-test` runs `npm install` only when node_modules is missing or web-ext differs, so a changed lockfile would go unnoticed in a worktree that lives for months. A stamp of the lockfile hash in node_modules says when the last install matched it.
export function ensure_dependencies({ worktree, run = (args) => spawnSync("npm", args, { cwd: worktree, encoding: "utf8" }) }) {
  const lock_hash = createHash("sha256").update(readFileSync(join(worktree, "package-lock.json"))).digest("hex");
  const stamp_path = join(worktree, "node_modules", ".beta-canary-lock-hash");
  const stamped = existsSync(stamp_path) ? readFileSync(stamp_path, "utf8") : undefined;
  if (stamped === lock_hash) return false;
  const result = run(["ci", "--no-audit", "--no-fund"]);
  if (result.status !== 0) throw new SetupError(`npm ci failed: ${(result.stderr || result.error?.message || "").trim().slice(-300)}`);
  writeFileSync(stamp_path, lock_hash);
  return true;
}

// ---- running pieces ----

const piece_of = (case_piece) => basename(case_piece).replace(/\.mjs$/, "");

// Reads one finished run: the failing piece names, or a setup error when the run left no report (the lock wait timed out, the build failed or the Firefox copy failed).
export function read_run({ exit_code, report }) {
  if (!report) return { setup_error: `the key test left no report (exit ${exit_code})`, failing: [] };
  const failing = new Set((report.failed_cases ?? []).map((failed) => piece_of(failed.piece)));
  const run_level = exit_code !== 0 && (failing.size === 0 || (report.failures ?? []).length > 0 || Boolean(report.incomplete));
  if (run_level) failing.add(WHOLE_RUN);
  return { failing: [...failing].sort() };
}

// The settings a canary run owns. Any other KEY_TEST_* variable (KEY_TEST_RENDER_NODE, KEY_TEST_SHARDS) describes the machine and passes through.
const OWNED_KEY_TEST_SETTINGS = new Set(["KEY_TEST_PIECES", "KEY_TEST_ONLY", "KEY_TEST_ORDER", "KEY_TEST_FIREFOX", "KEY_TEST_FIREFOX_SRC", "KEY_TEST_TIMINGS_FILE", "KEY_TEST_DEADLINE_S", "KEY_TEST_LOCK_WAIT_S"]);

export function key_test_env({ pieces, firefox_src, report_path, lock_wait_s = DEFAULT_LOCK_WAIT_S }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !OWNED_KEY_TEST_SETTINGS.has(name)));
  // Through the recipe's own wait, so the two-hour wait holds in the actual `just key-test` call. The canary never takes the key-test lock around it.
  env.KEY_TEST_LOCK_WAIT_S = String(lock_wait_s);
  env.KEY_TEST_PIECES = pieces.join(",");
  env.KEY_TEST_TIMINGS_FILE = report_path;
  // The default deadline leaves little room over an idle full run. A scheduled run may share the machine with agent sessions, and a deadline stop would read as a break of the module.
  env.KEY_TEST_DEADLINE_S = process.env.BETA_CANARY_DEADLINE_S || "900";
  if (firefox_src) env.KEY_TEST_FIREFOX_SRC = firefox_src;
  return env;
}

export function make_key_test_runner({ worktree, state_dir, stamp, lock_wait_s }) {
  return async ({ label, pieces, firefox_src }) => {
    mkdirSync(state_dir, { recursive: true });
    const report_path = join(state_dir, `run-${stamp}-${label}.json`);
    const log_stream = createWriteStream(join(state_dir, `run-${stamp}-${label}.log`));
    rmSync(report_path, { force: true });
    const child = spawn("just", ["key-test"], { cwd: worktree, env: key_test_env({ pieces, firefox_src, report_path, lock_wait_s }), stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.pipe(log_stream, { end: false });
    child.stderr.pipe(log_stream, { end: false });
    const exit_code = await new Promise((done) => {
      child.on("error", () => done(127));
      child.on("close", (code, signal) => done(code ?? (signal ? 128 : 1)));
    });
    log_stream.end();
    let report;
    try {
      report = JSON.parse(readFileSync(report_path, "utf8"));
    } catch {
      report = undefined;
    }
    return { exit_code, report };
  };
}

// Rerun what failed once on Beta, then run what still fails on the release Firefox. A failure on Beta only is a Beta break. A failure on both is a break of main.
export async function classify({ pieces, run_pieces, beta_src, log = () => {} }) {
  const pieces_of = (failing) => (failing.includes(WHOLE_RUN) ? pieces : failing);
  const stage = async (label, stage_pieces, firefox_src) => {
    log(`${label}: ${stage_pieces.length} piece${stage_pieces.length === 1 ? "" : "s"}`);
    const read = read_run(await run_pieces({ label, pieces: stage_pieces, firefox_src }));
    log(`${label}: ${read.setup_error ?? (read.failing.length === 0 ? "green" : `failing ${read.failing.join(", ")}`)}`);
    return read;
  };
  const first = await stage("beta", pieces, beta_src);
  if (first.setup_error) return { kind: "setup_error", detail: first.setup_error };
  if (first.failing.length === 0) return { kind: "green", flaky: [] };
  const rerun = await stage("beta-rerun", pieces_of(first.failing), beta_src);
  if (rerun.setup_error) return { kind: "setup_error", detail: rerun.setup_error };
  if (rerun.failing.length === 0) return { kind: "green", flaky: first.failing };
  const release = await stage("release", pieces_of(rerun.failing), undefined);
  if (release.setup_error) return { kind: "setup_error", detail: release.setup_error };
  // Only a whole-run failure of release Firefox is inconclusive: with no piece to name, Beta and main cannot be told apart. A whole-run failure on Beta alone is a Beta break.
  if (release.failing.includes(WHOLE_RUN)) return { kind: "setup_error", detail: "inconclusive: the release Firefox run failed as a whole, so Beta and main cannot be told apart" };
  const main_break = rerun.failing.filter((piece) => release.failing.includes(piece));
  const beta_only = rerun.failing.filter((piece) => !release.failing.includes(piece));
  return { kind: "fail", beta_only, main_break };
}

// ---- reports: the issue and the notification ----

export const signature_of = ({ beta_version, beta_only, main_break }) => JSON.stringify({ beta_version, beta_only: [...beta_only].sort(), main_break: [...main_break].sort() });

// Pure: what to do with the rolling issue, given the open one (or none) and the signature last reported.
export function decide_issue({ open_issue, last_signature, outcome, signature }) {
  if (outcome.kind === "setup_error") return { action: "none" };
  if (outcome.kind === "green") return open_issue ? { action: "close", number: open_issue.number } : { action: "none" };
  if (!open_issue) return { action: "create" };
  return signature === last_signature ? { action: "none" } : { action: "comment", number: open_issue.number };
}

const piece_list = (pieces) => pieces.map((piece) => (piece === WHOLE_RUN ? "- Beta did not start the key tests" : `- \`${piece}\``)).join("\n");

export function issue_text({ outcome, beta_version, main_commit }) {
  const sections = [];
  if (outcome.beta_only?.length) sections.push(`Failing on Firefox Beta ${beta_version} only. Release Firefox passes these pieces, so a Beta change broke them:\n\n${piece_list(outcome.beta_only)}`);
  if (outcome.main_break?.length) sections.push(`Failing on Firefox Beta ${beta_version} and on release Firefox. The break is in main, not in Beta:\n\n${piece_list(outcome.main_break)}`);
  sections.push(`Tested commit: ${main_commit}. Each failing piece failed twice on Beta.`);
  return sections.join("\n\n");
}

export const issue_labels = (outcome) => [ISSUE_LABEL, ...(outcome.main_break?.length ? [MAIN_BREAK_LABEL] : [])];

export function notification_text({ outcome, beta_version }) {
  if (outcome.kind === "setup_error") return { urgency: "normal", title: "Firefox Beta canary could not run", body: outcome.detail };
  const parts = [];
  const named_beta_only = outcome.beta_only.filter((piece) => piece !== WHOLE_RUN);
  if (outcome.beta_only.includes(WHOLE_RUN)) parts.push("Beta did not start the key tests");
  if (named_beta_only.length) parts.push(`${named_beta_only.length} piece${named_beta_only.length === 1 ? "" : "s"} break on Beta only`);
  if (outcome.main_break.length) parts.push(`${outcome.main_break.length} piece${outcome.main_break.length === 1 ? "" : "s"} break on main`);
  return { urgency: "critical", title: `Firefox Beta ${beta_version} canary failed`, body: parts.join(", ") };
}

// `gh` is a function (args, cwd) -> { status, stdout }. A failing call throws.
export function make_gh({ cwd, dry_run, log }) {
  return (args) => {
    if (dry_run) {
      log(`dry run, gh ${args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg)).join(" ")}`);
      return { status: 0, stdout: args[0] === "issue" && args[1] === "list" ? "[]" : "" };
    }
    const result = spawnSync("gh", args, { cwd, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${(result.stderr || "").trim()}`);
    return { status: 0, stdout: result.stdout };
  };
}

export function make_notify({ dry_run, log }) {
  return ({ urgency, title, body }) => {
    if (dry_run) return log(`dry run, notify-send -u ${urgency} "${title}" "${body}"`);
    spawnSync("notify-send", ["-u", urgency, "--app-name", "desertfox-beta-canary", title, body]);
  };
}

function ensure_labels(gh, labels) {
  const descriptions = { [ISSUE_LABEL]: "Reported by the Firefox Beta canary", [MAIN_BREAK_LABEL]: "The canary failure also shows on release Firefox" };
  for (const label of labels) gh(["label", "create", label, "--description", descriptions[label], "--force"]);
}

export function find_open_issue(gh) {
  const listed = JSON.parse(gh(["issue", "list", "--label", ISSUE_LABEL, "--state", "open", "--json", "number", "--limit", "1"]).stdout || "[]");
  return listed[0];
}

// Applies the decision and returns the signature to keep for the next run (undefined clears it).
export function apply_issue({ gh, decision, outcome, beta_version, main_commit, signature }) {
  if (decision.action === "none") return "keep";
  if (decision.action === "close") {
    gh(["issue", "close", String(decision.number), "--comment", `The module key tests pass on Firefox Beta ${beta_version}. Closing.`]);
    return undefined;
  }
  const body = issue_text({ outcome, beta_version, main_commit });
  ensure_labels(gh, [ISSUE_LABEL, MAIN_BREAK_LABEL]);
  if (decision.action === "create") {
    gh(["issue", "create", "--title", ISSUE_TITLE, "--body", body, ...issue_labels(outcome).flatMap((label) => ["--label", label])]);
  } else {
    const number = String(decision.number);
    gh(["issue", "comment", number, "--body", body]);
    const edit = outcome.main_break.length ? ["--add-label", MAIN_BREAK_LABEL] : ["--remove-label", MAIN_BREAK_LABEL];
    gh(["issue", "edit", number, ...edit]);
  }
  return signature;
}

// ---- the run ----

// Returns the exit code: 0 green, 1 a failure was found, 2 a setup error.
// `publish_issue` is false for a run with --pieces or --ref: a partial or off-main run never opens, comments on or closes the issue, and never writes the state file.
export async function run_canary({ deps, state_store, log = console.log, publish_issue = true }) {
  let beta_version = "unknown";
  let outcome;
  let main_commit = "unknown";
  let release_run_lock = () => {};
  try {
    try {
      release_run_lock = await deps.acquire_run_lock();
      await deps.wait_for_lock();
      const beta = await deps.get_beta();
      beta_version = beta.version;
      log(`Firefox Beta ${beta_version}`);
      try {
        main_commit = deps.prepare_worktree();
        log(`testing ${main_commit}`);
        if (deps.ensure_dependencies()) log("installed the dependencies from the lockfile");
        const pieces = deps.pieces();
        if (pieces.length === 0) throw new SetupError("no module key-test pieces (p54 to p57) in the worktree");
        outcome = await classify({ pieces, run_pieces: deps.run_pieces, beta_src: beta.firefox_dir, log });
      } finally {
        beta.remove();
      }
    } catch (error) {
      if (!(error instanceof SetupError)) throw error;
      outcome = { kind: "setup_error", detail: error.message };
    }
    log(`outcome: ${outcome.kind}`);
    if (outcome.kind === "green" && outcome.flaky.length) log(`passed on rerun, flaky on Beta: ${outcome.flaky.join(", ")}`);
    if (outcome.kind !== "green") deps.notify(notification_text({ outcome, beta_version }));
    if (outcome.kind !== "setup_error" && publish_issue) {
      const signature = outcome.kind === "fail" ? signature_of({ beta_version, ...outcome }) : undefined;
      try {
        const decision = decide_issue({ open_issue: find_open_issue(deps.gh), last_signature: state_store.read(), outcome, signature });
        log(`issue: ${decision.action}`);
        const kept = apply_issue({ gh: deps.gh, decision, outcome, beta_version, main_commit, signature });
        if (kept !== "keep") state_store.write(kept);
      } catch (error) {
        log(`issue step failed: ${error.message}`);
        deps.notify({ urgency: "normal", title: "Firefox Beta canary could not update its issue", body: error.message });
      }
    }
  } finally {
    release_run_lock();
  }
  return { green: 0, fail: 1, setup_error: 2 }[outcome.kind];
}

export function file_state_store(path, dry_run) {
  return {
    read: () => {
      try {
        return JSON.parse(readFileSync(path, "utf8")).signature;
      } catch {
        return undefined;
      }
    },
    write: (signature) => {
      if (dry_run) return;
      if (signature === undefined) rmSync(path, { force: true });
      else writeFileSync(path, JSON.stringify({ signature }));
    },
  };
}

export function prune_logs(state_dir) {
  const cutoff = Date.now() - LOG_KEEP_DAYS * 86400000;
  for (const name of readdirSync(state_dir)) {
    if (name.startsWith("run-") && statSync(join(state_dir, name)).mtimeMs < cutoff) rmSync(join(state_dir, name), { recursive: true, force: true });
  }
}

function parse_args(argv) {
  const options = { dry_run: false, ref: DEFAULT_REF };
  for (let index = 1; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--dry-run") options.dry_run = true;
    else if (flag === "--worktree") options.worktree = argv[++index];
    else if (flag === "--ref") options.ref = argv[++index];
    else if (flag === "--pieces") options.pieces = argv[++index].split(",");
    else throw new Error(`unknown option ${flag}`);
  }
  return options;
}

async function main(argv) {
  if (argv[0] !== "run") throw new Error("usage: canary.mjs run [--dry-run] [--worktree <dir>] [--ref <git ref>] [--pieces <a,b>]\n  --dry-run skips only GitHub and the notifications. It still resets the canary worktree and runs the key tests.");
  const options = parse_args(argv);
  const worktree = options.worktree ?? default_worktree();
  const cache_dir = default_cache_dir();
  const state_dir = default_state_dir();
  mkdirSync(state_dir, { recursive: true });
  prune_logs(state_dir);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const log_stream = createWriteStream(join(state_dir, `run-${stamp}-canary.log`));
  const log = (line) => {
    const text = `${new Date().toISOString()} beta-canary: ${line}`;
    console.log(text);
    log_stream.write(`${text}\n`);
  };
  const lock_wait_s = Number(process.env.BETA_CANARY_LOCK_WAIT_S) || DEFAULT_LOCK_WAIT_S;
  const deps = {
    acquire_run_lock: () => acquire_run_lock({ lock_path: join(state_dir, "canary.lock"), timeout_ms: lock_wait_s * 1000, log }),
    wait_for_lock: () => wait_for_lock({ timeout_ms: lock_wait_s * 1000, log }),
    get_beta: async () => {
      const { version, url } = await resolve_beta();
      const tarball = await fetch_beta_tarball({ version, url, cache_dir });
      sweep_cache(cache_dir, tarball);
      return { version, ...unpack_beta({ tarball, cache_dir }) };
    },
    prepare_worktree: () => prepare_worktree({ worktree, ref: options.ref }),
    ensure_dependencies: () => ensure_dependencies({ worktree }),
    pieces: () => options.pieces ?? module_piece_names(worktree),
    run_pieces: make_key_test_runner({ worktree, state_dir, stamp, lock_wait_s }),
    gh: make_gh({ cwd: worktree, dry_run: options.dry_run, log }),
    notify: make_notify({ dry_run: options.dry_run, log }),
  };
  const started = Date.now();
  const publish_issue = options.pieces === undefined && options.ref === DEFAULT_REF;
  if (!publish_issue) log("a run with --pieces or --ref changes no issue");
  const code = await run_canary({ deps, state_store: file_state_store(join(state_dir, "state.json"), options.dry_run), log, publish_issue });
  log(`done in ${Math.round((Date.now() - started) / 1000)} s, exit ${code}`);
  log_stream.end();
  process.exitCode = code;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`beta-canary aborted: ${error.stack}`);
    process.exit(3);
  });
}
