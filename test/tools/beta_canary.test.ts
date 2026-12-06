import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ISSUE_LABEL,
  MAIN_BREAK_LABEL,
  SetupError,
  WHOLE_RUN,
  apply_issue,
  beta_version_of,
  classify,
  decide_issue,
  fetch_beta_tarball,
  file_state_store,
  issue_text,
  key_test_env,
  notification_text,
  read_run,
  resolve_beta,
  run_canary,
  signature_of,
  sweep_cache,
  ensure_dependencies,
  acquire_run_lock,
  prune_logs,
  unpack_beta,
  wait_for_lock,
  // @ts-expect-error The tool is plain JavaScript without types.
} from "../../tools/beta_canary/canary.mjs";
import { make_tmp_dir } from "../support/tmp_dir.ts";

const BETA_TARGET = "https://cdn.example/pub/firefox/releases/151.0b3/linux-x86_64/en-US/firefox-151.0b3.tar.xz";

function report_of(failed_pieces: string[], extra: Record<string, unknown> = {}) {
  return { failed_cases: failed_pieces.map((piece) => ({ piece: `${piece}.mjs`, name: "case", reason: "x" })), failures: [], ...extra };
}

// A runner that answers each stage from a script, so a test sees which stages ran and with which pieces.
function scripted_runner(script: Record<string, { exit_code: number; report?: unknown }>) {
  const calls: { label: string; pieces: string[]; firefox_src: string | undefined }[] = [];
  const run_pieces = async ({ label, pieces, firefox_src }: { label: string; pieces: string[]; firefox_src?: string }) => {
    calls.push({ label, pieces, firefox_src });
    return script[label];
  };
  return { run_pieces, calls };
}

// A holder that says it has the lock and keeps it until its stdin closes.
async function hold_lock(lock_path: string, t: { after: (fn: () => void) => void }) {
  const holder = spawn("flock", ["-o", lock_path, "sh", "-c", "echo held; read _"], { stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => holder.kill());
  await new Promise((done) => holder.stdout.once("data", done));
  return () => holder.stdin.end();
}

test("the lock wait holds until another run lets go of the lock, then times out when it never does", async (t) => {
  const dir = make_tmp_dir("beta-canary-lock-", t);
  const lock_path = join(dir, "lock");
  const release = await hold_lock(lock_path, t);
  const events: string[] = [];
  const waited = wait_for_lock({
    lock_path,
    timeout_ms: 30000,
    poll_ms: 20,
    log: () => {
      events.push("waiting");
      release();
      events.push("released");
    },
  }).then(() => events.push("returned"));
  await waited;
  assert.deepEqual(events, ["waiting", "released", "returned"]);

  const release_again = await hold_lock(lock_path, t);
  await assert.rejects(wait_for_lock({ lock_path, timeout_ms: 100, poll_ms: 20 }), SetupError);
  release_again();
});

test("the Beta version comes from the redirect target, and a link with no redirect is a setup error", async () => {
  assert.equal(beta_version_of(BETA_TARGET), "151.0b3");
  const headers = (location?: string) => ({ get: () => location ?? null });
  const found = await resolve_beta({ fetch_fn: async () => ({ status: 302, headers: headers(BETA_TARGET) }) });
  assert.deepEqual(found, { version: "151.0b3", url: BETA_TARGET });
  await assert.rejects(resolve_beta({ fetch_fn: async () => ({ status: 200, headers: headers() }) }), SetupError);
  await assert.rejects(resolve_beta({ fetch_fn: async () => { throw new Error("offline"); } }), SetupError);
});

function body_of(chunks: (string | Error)[]) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        if (chunk instanceof Error) return controller.error(chunk);
        controller.enqueue(new TextEncoder().encode(chunk));
      }
      controller.close();
    },
  });
}

test("a failed or short download leaves no Beta file and the next run downloads again", async (t) => {
  const cache_dir = make_tmp_dir("beta-canary-cache-", t);
  const args = { version: "151.0b3", url: BETA_TARGET, cache_dir };
  const broken = async () => ({ ok: true, status: 200, headers: { get: () => null }, body: body_of(["half", new Error("connection reset")]) });
  await assert.rejects(fetch_beta_tarball({ ...args, fetch_fn: broken }), SetupError);
  assert.deepEqual(readdirSync(cache_dir), []);

  const short = async () => ({ ok: true, status: 200, headers: { get: () => "100" }, body: body_of(["only ten b"]) });
  await assert.rejects(fetch_beta_tarball({ ...args, fetch_fn: short }), SetupError);
  assert.deepEqual(readdirSync(cache_dir), []);

  const refused = async () => ({ ok: false, status: 503, headers: { get: () => null }, body: null });
  await assert.rejects(fetch_beta_tarball({ ...args, fetch_fn: refused }), SetupError);

  let downloads = 0;
  const good = async () => {
    downloads += 1;
    return { ok: true, status: 200, headers: { get: () => "9" }, body: body_of(["complete!"]) };
  };
  const path = await fetch_beta_tarball({ ...args, fetch_fn: good });
  assert.equal(readFileSync(path, "utf8"), "complete!");
  assert.equal(await fetch_beta_tarball({ ...args, fetch_fn: good }), path);
  assert.equal(downloads, 1, "a cached build downloads once");
});

test("a failed unpack removes its folder and the tarball, and the sweep removes what a killed run left", (t) => {
  const cache_dir = make_tmp_dir("beta-canary-unpack-", t);
  const bad_tarball = join(cache_dir, "firefox-151.0b3.tar.xz");
  writeFileSync(bad_tarball, "not a tarball");
  assert.throws(() => unpack_beta({ tarball: bad_tarball, cache_dir }), SetupError);
  assert.deepEqual(readdirSync(cache_dir), []);

  const source = make_tmp_dir("beta-canary-src-", t);
  mkdirSync(join(source, "firefox"));
  writeFileSync(join(source, "firefox", "firefox"), "binary");
  const good_tarball = join(cache_dir, "firefox-151.0b3.tar.gz");
  assert.equal(spawnSync("tar", ["-czf", good_tarball, "-C", source, "firefox"]).status, 0);
  const unpacked = unpack_beta({ tarball: good_tarball, cache_dir });
  assert.equal(readFileSync(join(unpacked.firefox_dir, "firefox"), "utf8"), "binary");
  unpacked.remove();
  assert.deepEqual(readdirSync(cache_dir), ["firefox-151.0b3.tar.gz"]);

  // A tarball without a firefox binary is as bad as a broken one.
  const empty_source = make_tmp_dir("beta-canary-empty-", t);
  mkdirSync(join(empty_source, "firefox"));
  writeFileSync(join(empty_source, "firefox", "readme"), "x");
  const hollow = join(cache_dir, "firefox-152.0b1.tar.gz");
  spawnSync("tar", ["-czf", hollow, "-C", empty_source, "firefox"]);
  assert.throws(() => unpack_beta({ tarball: hollow, cache_dir }), SetupError);
  assert.equal(existsSync(hollow), false);

  mkdirSync(join(cache_dir, "unpack.dead"));
  writeFileSync(join(cache_dir, "firefox-150.0b9.tar.xz.part"), "half");
  writeFileSync(join(cache_dir, "firefox-150.0b9.tar.xz"), "old build");
  sweep_cache(cache_dir, good_tarball);
  assert.deepEqual(readdirSync(cache_dir), ["firefox-151.0b3.tar.gz"]);
});

test("read_run names failing pieces, and a missing report is a setup error", () => {
  assert.deepEqual(read_run({ exit_code: 0, report: report_of([]) }), { failing: [] });
  assert.deepEqual(read_run({ exit_code: 1, report: report_of(["p55_b", "p54_a", "p55_b"]) }), { failing: ["p54_a", "p55_b"] });
  assert.deepEqual(read_run({ exit_code: 1, report: report_of([]) }), { failing: [WHOLE_RUN] });
  assert.deepEqual(read_run({ exit_code: 1, report: report_of(["p54_a"], { incomplete: { reason: "deadline" } }) }).failing, [WHOLE_RUN, "p54_a"]);
  assert.match(read_run({ exit_code: 1, report: undefined }).setup_error, /no report/);
});

const PIECES = ["p54_a", "p55_b", "p56_c"];

test("a green first run stops after one stage", async () => {
  const { run_pieces, calls } = scripted_runner({ beta: { exit_code: 0, report: report_of([]) } });
  assert.deepEqual(await classify({ pieces: PIECES, run_pieces, beta_src: "/beta" }), { kind: "green", flaky: [] });
  assert.deepEqual(calls.map((call) => call.label), ["beta"]);
});

test("a failure that passes on rerun is green and named as flaky", async () => {
  const { run_pieces, calls } = scripted_runner({
    beta: { exit_code: 1, report: report_of(["p55_b"]) },
    "beta-rerun": { exit_code: 0, report: report_of([]) },
  });
  assert.deepEqual(await classify({ pieces: PIECES, run_pieces, beta_src: "/beta" }), { kind: "green", flaky: ["p55_b"] });
  assert.deepEqual(calls.map((call) => [call.label, call.pieces, call.firefox_src]), [["beta", PIECES, "/beta"], ["beta-rerun", ["p55_b"], "/beta"]]);
});

test("a piece that fails twice on Beta is a Beta break when release passes it and a main break when release fails it", async () => {
  const { run_pieces, calls } = scripted_runner({
    beta: { exit_code: 1, report: report_of(["p54_a", "p55_b", "p56_c"]) },
    "beta-rerun": { exit_code: 1, report: report_of(["p54_a", "p55_b"]) },
    release: { exit_code: 1, report: report_of(["p55_b"]) },
  });
  const outcome = await classify({ pieces: PIECES, run_pieces, beta_src: "/beta" });
  assert.deepEqual(outcome, { kind: "fail", beta_only: ["p54_a"], main_break: ["p55_b"] });
  assert.deepEqual(calls.map((call) => [call.label, call.pieces, call.firefox_src]), [
    ["beta", PIECES, "/beta"],
    ["beta-rerun", PIECES, "/beta"],
    ["release", ["p54_a", "p55_b"], undefined],
  ]);
});

test("a whole-run failure on Beta reruns every piece, and a clean rerun is green", async () => {
  const { run_pieces, calls } = scripted_runner({
    beta: { exit_code: 1, report: report_of([]) },
    "beta-rerun": { exit_code: 0, report: report_of([]) },
  });
  const outcome = await classify({ pieces: PIECES, run_pieces, beta_src: "/beta" });
  assert.deepEqual(outcome, { kind: "green", flaky: [WHOLE_RUN] });
  assert.deepEqual(calls.map((call) => call.pieces), [PIECES, PIECES]);
});

test("a Beta that fails to start the key tests is a Beta break when release passes, named in the notification and the issue", async () => {
  const { run_pieces, calls } = scripted_runner({
    beta: { exit_code: 1, report: report_of([]) },
    "beta-rerun": { exit_code: 1, report: report_of([]) },
    release: { exit_code: 0, report: report_of([]) },
  });
  const outcome = await classify({ pieces: PIECES, run_pieces, beta_src: "/beta" });
  assert.deepEqual(outcome, { kind: "fail", beta_only: [WHOLE_RUN], main_break: [] });
  assert.deepEqual(calls.map((call) => call.pieces), [PIECES, PIECES, PIECES]);
  assert.match(notification_text({ outcome, beta_version: "151.0b3" }).body, /Beta did not start the key tests/);
  assert.match(issue_text({ outcome, beta_version: "151.0b3", main_commit: "abc1234" }), /Beta did not start the key tests/);
  const gh = stub_gh([]);
  const run = stub_deps({ beta: { exit_code: 1, report: report_of([]) }, "beta-rerun": { exit_code: 1, report: report_of([]) }, release: { exit_code: 0, report: report_of([]) } }, gh.gh);
  assert.equal(await run_canary({ deps: run.deps, state_store: memory_store(), log: () => {} }), 1);
  assert.ok(gh.calls.some((call) => call[1] === "create"));
});

test("a release run that fails as a whole is inconclusive: no Beta break and no main break", async () => {
  const { run_pieces } = scripted_runner({
    beta: { exit_code: 1, report: report_of(["p54_a"]) },
    "beta-rerun": { exit_code: 1, report: report_of(["p54_a"]) },
    release: { exit_code: 1, report: report_of([]) },
  });
  const outcome = await classify({ pieces: PIECES, run_pieces, beta_src: "/beta" });
  assert.equal(outcome.kind, "setup_error");
  assert.match(outcome.detail, /inconclusive/);
});

test("an inconclusive run notifies and leaves the issue alone", async () => {
  const gh = stub_gh([7]);
  const script = {
    beta: { exit_code: 1, report: report_of(["p54_a"]) },
    "beta-rerun": { exit_code: 1, report: report_of(["p54_a"]) },
    release: { exit_code: 1, report: report_of([]) },
  };
  const run = stub_deps(script, gh.gh);
  assert.equal(await run_canary({ deps: run.deps, state_store: memory_store("kept"), log: () => {} }), 2);
  assert.equal(gh.calls.length, 0);
  assert.equal(run.notes.length, 1);
});

test("a run with no report at any stage is a setup error and later stages do not run", async () => {
  for (const stage of ["beta", "beta-rerun", "release"]) {
    const script: Record<string, { exit_code: number; report?: unknown }> = {
      beta: { exit_code: 1, report: report_of(["p54_a"]) },
      "beta-rerun": { exit_code: 1, report: report_of(["p54_a"]) },
      release: { exit_code: 1, report: report_of(["p54_a"]) },
    };
    script[stage] = { exit_code: 1, report: undefined };
    const { run_pieces, calls } = scripted_runner(script);
    const outcome = await classify({ pieces: PIECES, run_pieces, beta_src: "/beta" });
    assert.equal(outcome.kind, "setup_error", stage);
    assert.equal(calls.at(-1)?.label, stage);
  }
});

const FAIL = { kind: "fail", beta_only: ["p54_a"], main_break: [] };
const SIGNATURE = signature_of({ beta_version: "151.0b3", ...FAIL });

test("the issue state machine opens, stays quiet, comments on change, closes and ignores setup errors", () => {
  const open_issue = { number: 7 };
  assert.deepEqual(decide_issue({ open_issue: undefined, last_signature: undefined, outcome: FAIL, signature: SIGNATURE }), { action: "create" });
  assert.deepEqual(decide_issue({ open_issue, last_signature: SIGNATURE, outcome: FAIL, signature: SIGNATURE }), { action: "none" });
  const other_set = signature_of({ beta_version: "151.0b3", beta_only: ["p54_a", "p56_c"], main_break: [] });
  assert.deepEqual(decide_issue({ open_issue, last_signature: SIGNATURE, outcome: FAIL, signature: other_set }), { action: "comment", number: 7 });
  const other_build = signature_of({ beta_version: "151.0b4", beta_only: ["p54_a"], main_break: [] });
  assert.deepEqual(decide_issue({ open_issue, last_signature: SIGNATURE, outcome: FAIL, signature: other_build }), { action: "comment", number: 7 });
  assert.deepEqual(decide_issue({ open_issue, last_signature: undefined, outcome: FAIL, signature: SIGNATURE }), { action: "comment", number: 7 });
  assert.deepEqual(decide_issue({ open_issue, last_signature: SIGNATURE, outcome: { kind: "green", flaky: [] }, signature: undefined }), { action: "close", number: 7 });
  assert.deepEqual(decide_issue({ open_issue: undefined, last_signature: undefined, outcome: { kind: "green", flaky: [] }, signature: undefined }), { action: "none" });
  assert.deepEqual(decide_issue({ open_issue, last_signature: SIGNATURE, outcome: { kind: "setup_error", detail: "x" }, signature: undefined }), { action: "none" });
  assert.deepEqual(decide_issue({ open_issue: undefined, last_signature: undefined, outcome: { kind: "setup_error", detail: "x" }, signature: undefined }), { action: "none" });
});

// A gh that records every call and answers the issue list from `open_numbers`.
function stub_gh(open_numbers: number[]) {
  const calls: string[][] = [];
  const gh = (args: string[]) => {
    calls.push(args);
    return { status: 0, stdout: args[0] === "issue" && args[1] === "list" ? JSON.stringify(open_numbers.map((number) => ({ number }))) : "" };
  };
  return { gh, calls };
}

function stub_deps(outcome_script: Record<string, { exit_code: number; report?: unknown }>, gh: (args: string[]) => unknown, over: Record<string, unknown> = {}) {
  const notes: { urgency: string; title: string; body: string }[] = [];
  const removed: string[] = [];
  const events: string[] = [];
  const { run_pieces } = scripted_runner(outcome_script);
  const deps = {
    acquire_run_lock: async () => () => { events.push("run lock released"); },
    wait_for_lock: async () => {},
    get_beta: async () => ({ version: "151.0b3", firefox_dir: "/beta", remove: () => removed.push("beta") }),
    prepare_worktree: () => "abc1234",
    ensure_dependencies: () => false,
    pieces: () => PIECES,
    run_pieces,
    gh,
    notify: (note: { urgency: string; title: string; body: string }) => notes.push(note),
    ...over,
  };
  return { deps, notes, removed, events };
}

function memory_store(initial?: string) {
  let value = initial;
  const writes: (string | undefined)[] = [];
  return { read: () => value, write: (next?: string) => { value = next; writes.push(next); }, writes };
}

const FAILING_SCRIPT = {
  beta: { exit_code: 1, report: report_of(["p54_a"]) },
  "beta-rerun": { exit_code: 1, report: report_of(["p54_a"]) },
  release: { exit_code: 0, report: report_of([]) },
};

test("a run drives the issue from open to quiet to comment to close, with a notification on every failure", async () => {
  const store = memory_store();
  const quiet = () => {};

  const first = stub_gh([]);
  const run_one = stub_deps(FAILING_SCRIPT, first.gh);
  assert.equal(await run_canary({ deps: run_one.deps, state_store: store, log: quiet }), 1);
  assert.deepEqual(first.calls.map((call) => call.slice(0, 2).join(" ")), ["issue list", "label create", "label create", "issue create"]);
  assert.equal(run_one.notes[0]!.urgency, "critical");
  assert.deepEqual(run_one.removed, ["beta"]);

  const second = stub_gh([7]);
  const run_two = stub_deps(FAILING_SCRIPT, second.gh);
  assert.equal(await run_canary({ deps: run_two.deps, state_store: store, log: quiet }), 1);
  assert.deepEqual(second.calls.map((call) => call.slice(0, 2).join(" ")), ["issue list"], "same set and build: no comment");
  assert.equal(run_two.notes.length, 1);

  const third = stub_gh([7]);
  const changed = { ...FAILING_SCRIPT, "beta-rerun": { exit_code: 1, report: report_of(["p54_a", "p56_c"]) }, release: { exit_code: 1, report: report_of(["p56_c"]) } };
  const run_three = stub_deps(changed, third.gh);
  assert.equal(await run_canary({ deps: run_three.deps, state_store: store, log: quiet }), 1);
  const comment = third.calls.find((call) => call[1] === "comment");
  assert.ok(comment && comment.includes("7"));
  assert.ok(third.calls.some((call) => call[1] === "edit" && call.includes("--add-label") && call.includes(MAIN_BREAK_LABEL)));

  const fourth = stub_gh([7]);
  const green = { beta: { exit_code: 0, report: report_of([]) } };
  const run_four = stub_deps(green, fourth.gh);
  assert.equal(await run_canary({ deps: run_four.deps, state_store: store, log: quiet }), 0);
  assert.deepEqual(fourth.calls.map((call) => call.slice(0, 2).join(" ")), ["issue list", "issue close"]);
  assert.equal(run_four.notes.length, 0);
  assert.equal(store.read(), undefined);
});

test("a setup error notifies and never touches gh", async () => {
  const gh = stub_gh([7]);
  const broken_download = async () => {
    throw new SetupError("the Beta download failed: offline");
  };
  const run = stub_deps({}, gh.gh, { get_beta: broken_download });
  assert.equal(await run_canary({ deps: run.deps, state_store: memory_store("old"), log: () => {} }), 2);
  assert.equal(gh.calls.length, 0);
  assert.equal(run.notes.length, 1);
  assert.match(run.notes[0]!.body, /download failed/);

  const worktree_error = stub_deps({}, gh.gh, { prepare_worktree: () => { throw new SetupError("git fetch origin failed"); } });
  assert.equal(await run_canary({ deps: worktree_error.deps, state_store: memory_store(), log: () => {} }), 2);
  assert.equal(gh.calls.length, 0);
  assert.deepEqual(worktree_error.removed, ["beta"], "the unpacked Beta is removed after a worktree error");

  const no_report = stub_deps({ beta: { exit_code: 1 } }, gh.gh);
  assert.equal(await run_canary({ deps: no_report.deps, state_store: memory_store(), log: () => {} }), 2);
  assert.equal(gh.calls.length, 0);
  assert.deepEqual(no_report.removed, ["beta"], "the unpacked Beta is removed after a setup error in the run");
});

test("a gh failure is reported by notification and keeps the stored signature", async () => {
  const store = memory_store("kept");
  const run = stub_deps(FAILING_SCRIPT, () => { throw new Error("gh issue list failed: no auth"); });
  assert.equal(await run_canary({ deps: run.deps, state_store: store, log: () => {} }), 1);
  assert.equal(run.notes.length, 2);
  assert.equal(store.read(), "kept");
});

test("a lock timeout is a setup error before anything downloads", async () => {
  let downloaded = false;
  const run = stub_deps({}, stub_gh([]).gh, {
    wait_for_lock: async () => { throw new SetupError("the key-test lock stayed busy"); },
    get_beta: async () => { downloaded = true; },
  });
  assert.equal(await run_canary({ deps: run.deps, state_store: memory_store(), log: () => {} }), 2);
  assert.equal(downloaded, false);
});

test("issue text is generic: no owner, no planning, no local paths", () => {
  const texts = [
    issue_text({ outcome: { beta_only: ["p54_a"], main_break: ["p55_b"] }, beta_version: "151.0b3", main_commit: "abc1234" }),
    notification_text({ outcome: { kind: "fail", beta_only: ["p54_a"], main_break: [] }, beta_version: "151.0b3" }).body,
  ];
  const { gh, calls } = stub_gh([]);
  apply_issue({ gh, decision: { action: "create" }, outcome: { kind: "fail", beta_only: ["p54_a"], main_break: ["p55_b"] }, beta_version: "151.0b3", main_commit: "abc1234", signature: "s" });
  texts.push(...calls.flat());
  const forbidden = [userInfo().username, homedir(), "/home/", ".plans", "plan doc", "worktree", "orchestrator"];
  for (const text of texts) for (const word of forbidden) assert.ok(!text.toLowerCase().includes(word.toLowerCase()), `"${word}" in: ${text}`);
  assert.ok(calls.some((call) => call.includes(ISSUE_LABEL)));
});

test("the state store keeps the signature in a file and clears it", (t) => {
  const dir = make_tmp_dir("beta-canary-state-", t);
  const store = file_state_store(join(dir, "state.json"), false);
  assert.equal(store.read(), undefined);
  store.write("sig");
  assert.equal(store.read(), "sig");
  store.write(undefined);
  assert.equal(store.read(), undefined);
  const dry = file_state_store(join(dir, "state.json"), true);
  dry.write("sig");
  assert.equal(existsSync(join(dir, "state.json")), false);
});

test("a canary run gets its own deadline and drops the caller's key-test settings", (t) => {
  process.env.KEY_TEST_ONLY = "p1";
  process.env.KEY_TEST_FIREFOX = "/elsewhere";
  t.after(() => {
    delete process.env.KEY_TEST_ONLY;
    delete process.env.KEY_TEST_FIREFOX;
  });
  const env = key_test_env({ pieces: ["p54_a", "p55_b"], firefox_src: "/beta", report_path: "/r.json" });
  assert.equal(env.KEY_TEST_PIECES, "p54_a,p55_b");
  assert.equal(env.KEY_TEST_FIREFOX_SRC, "/beta");
  assert.equal(env.KEY_TEST_TIMINGS_FILE, "/r.json");
  assert.equal(env.KEY_TEST_DEADLINE_S, "900");
  assert.equal(env.KEY_TEST_ONLY, undefined);
  assert.equal(env.KEY_TEST_FIREFOX, undefined);
  assert.equal(key_test_env({ pieces: ["p54_a"], report_path: "/r.json" }).KEY_TEST_FIREFOX_SRC, undefined);
});

test("the unpacked Beta is removed after every error that follows the download", async () => {
  const gh = stub_gh([]);
  const store = memory_store();
  const worktree_error = stub_deps({}, gh.gh, { prepare_worktree: () => { throw new SetupError("git fetch origin failed"); } });
  assert.equal(await run_canary({ deps: worktree_error.deps, state_store: store, log: () => {} }), 2);
  assert.deepEqual(worktree_error.removed, ["beta"]);
  const no_pieces = stub_deps({}, gh.gh, { pieces: () => [] });
  assert.equal(await run_canary({ deps: no_pieces.deps, state_store: store, log: () => {} }), 2);
  assert.deepEqual(no_pieces.removed, ["beta"]);
  const bug = stub_deps({}, gh.gh, { pieces: () => { throw new Error("readdir failed"); } });
  await assert.rejects(run_canary({ deps: bug.deps, state_store: store, log: () => {} }), /readdir failed/);
  assert.deepEqual(bug.removed, ["beta"]);
  assert.deepEqual(bug.events, ["run lock released"]);
});

test("the run lock keeps two canary runs apart until the first ends, and times out when it never ends", async (t) => {
  const dir = make_tmp_dir("beta-canary-runlock-", t);
  const lock_path = join(dir, "canary.lock");
  const release_first = await acquire_run_lock({ lock_path, timeout_ms: 5000, poll_ms: 20 });
  const events: string[] = [];
  // The second run logs once it has seen the lock busy. Only then does the test release the first.
  const second = acquire_run_lock({
    lock_path,
    timeout_ms: 30000,
    poll_ms: 20,
    log: () => {
      events.push("second waits");
      release_first();
      events.push("first released");
    },
  }).then((release: () => void) => {
    events.push("second holds");
    return release;
  });
  const release_second = await second;
  assert.deepEqual(events, ["second waits", "first released", "second holds"]);
  await assert.rejects(acquire_run_lock({ lock_path, timeout_ms: 100, poll_ms: 20 }), SetupError);
  release_second();
  (await acquire_run_lock({ lock_path, timeout_ms: 5000, poll_ms: 20 }))();
});

test("a canary run holds its run lock to the end, through the issue update, and frees it after a setup error", async () => {
  const order: string[] = [];
  const gh = (args: string[]) => {
    order.push(`gh ${args[0]} ${args[1]}`);
    return { status: 0, stdout: args[1] === "list" ? "[]" : "" };
  };
  const run = stub_deps(FAILING_SCRIPT, gh, { acquire_run_lock: async () => () => order.push("run lock released") });
  await run_canary({ deps: run.deps, state_store: memory_store(), log: () => {} });
  assert.equal(order.at(-1), "run lock released");
  assert.ok(order.some((entry) => entry.startsWith("gh issue create")));
  const failed = stub_deps({}, gh, { get_beta: async () => { throw new SetupError("offline"); } });
  await run_canary({ deps: failed.deps, state_store: memory_store(), log: () => {} });
  assert.deepEqual(failed.events, ["run lock released"]);
});

test("the key-test wait goes through the recipe, and the machine's own KEY_TEST_ settings pass through", (t) => {
  process.env.KEY_TEST_RENDER_NODE = "/dev/dri/renderD129";
  process.env.KEY_TEST_ORDER = "reverse";
  t.after(() => {
    delete process.env.KEY_TEST_RENDER_NODE;
    delete process.env.KEY_TEST_ORDER;
  });
  const env = key_test_env({ pieces: ["p54_a"], report_path: "/r.json", lock_wait_s: 7200 });
  assert.equal(env.KEY_TEST_RENDER_NODE, "/dev/dri/renderD129");
  assert.equal(env.KEY_TEST_ORDER, undefined);
  assert.equal(env.KEY_TEST_LOCK_WAIT_S, "7200");
  const recipe = readFileSync(join(import.meta.dirname, "..", "..", "justfile"), "utf8");
  assert.match(recipe, /exec flock -o -w "\$lock_wait_s" "\$lock_file" "\$\{run_cmd\[@\]\}"/);
  assert.match(recipe, /lock_wait_s="\$\{KEY_TEST_LOCK_WAIT_S:-900\}"/);
});

test("prune_logs removes expired files and diagnostic folders and keeps the rest", (t) => {
  const dir = make_tmp_dir("beta-canary-prune-", t);
  const old = new Date(Date.now() - 40 * 86400000);
  mkdirSync(join(dir, "run-old-diagnostics", "s1"), { recursive: true });
  writeFileSync(join(dir, "run-old-diagnostics", "s1", "x.txt"), "x");
  writeFileSync(join(dir, "run-old.log"), "x");
  writeFileSync(join(dir, "run-new.log"), "x");
  writeFileSync(join(dir, "state.json"), "{}");
  for (const name of ["run-old-diagnostics", "run-old.log", "state.json"]) utimesSync(join(dir, name), old, old);
  prune_logs(dir);
  assert.deepEqual(readdirSync(dir).sort(), ["run-new.log", "state.json"]);
});

test("a run with --pieces or --ref still notifies but never touches the issue or the saved state", async () => {
  const gh = stub_gh([7]);
  const store = memory_store("kept");
  const run = stub_deps(FAILING_SCRIPT, gh.gh);
  assert.equal(await run_canary({ deps: run.deps, state_store: store, log: () => {}, publish_issue: false }), 1);
  assert.equal(gh.calls.length, 0);
  assert.deepEqual(store.writes, []);
  assert.equal(run.notes.length, 1);
  const green = stub_deps({ beta: { exit_code: 0, report: report_of([]) } }, gh.gh);
  assert.equal(await run_canary({ deps: green.deps, state_store: store, log: () => {}, publish_issue: false }), 0);
  assert.equal(gh.calls.length, 0, "a green partial run does not close the issue");
});

test("the dependencies install when the lockfile changed, stay when it did not, and a failed install is a setup error", (t) => {
  const worktree = make_tmp_dir("beta-canary-deps-", t);
  writeFileSync(join(worktree, "package-lock.json"), "one");
  const installs: string[][] = [];
  const ok = (args: string[]) => {
    installs.push(args);
    mkdirSync(join(worktree, "node_modules"), { recursive: true });
    return { status: 0, stderr: "" };
  };
  assert.equal(ensure_dependencies({ worktree, run: ok }), true);
  assert.deepEqual(installs, [["ci", "--no-audit", "--no-fund"]]);
  assert.equal(ensure_dependencies({ worktree, run: ok }), false);
  assert.equal(installs.length, 1);
  writeFileSync(join(worktree, "package-lock.json"), "two");
  assert.equal(ensure_dependencies({ worktree, run: ok }), true);
  writeFileSync(join(worktree, "package-lock.json"), "three");
  assert.throws(() => ensure_dependencies({ worktree, run: () => ({ status: 1, stderr: "network down" }) }), SetupError);
  assert.equal(ensure_dependencies({ worktree, run: ok }), true, "a failed install leaves no stamp that a later run trusts");
});

test("a failed dependency install is a setup error that removes the Beta and leaves the issue alone", async () => {
  const gh = stub_gh([7]);
  const run = stub_deps({}, gh.gh, { ensure_dependencies: () => { throw new SetupError("npm ci failed: offline"); } });
  assert.equal(await run_canary({ deps: run.deps, state_store: memory_store(), log: () => {} }), 2);
  assert.equal(gh.calls.length, 0);
  assert.deepEqual(run.removed, ["beta"]);
});
