import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parse_prereleases, parse_run_artifacts, plan_beta, type PlanInput } from "../../tools/beta_plan.ts";
import { make_tmp_dir } from "../support/tmp_dir.ts";

const script = new URL("../../tools/beta_plan.ts", import.meta.url).pathname;
const HEAD = "h".repeat(40);
const OLD = "o".repeat(40);
const OLDER = "p".repeat(40);

// The channel and the newest prerelease both name 1.0.2.10, and nothing waits.
const settled: PlanInput = {
  event: "schedule",
  paused: false,
  head_sha: HEAD,
  channel_version: "1.0.2.10",
  prereleases: [
    { version: "1.0.2.9", target_sha: OLDER },
    { version: "1.0.2.10", target_sha: OLD },
  ],
  markers: [
    { version: "1.0.2.9", run_id: 9, sha: OLDER },
    { version: "1.0.2.10", run_id: 10, sha: OLD },
  ],
  builds: [
    { version: "1.0.2.9", run_id: 9, sha: OLDER },
    { version: "1.0.2.10", run_id: 10, sha: OLD },
  ],
};

test("a nightly with a new HEAD and nothing waiting uploads it", () => {
  const decision = plan_beta(settled);
  assert.equal(decision.build, true);
  assert.equal(decision.fetch, false);
  assert.deepEqual(decision.pending, []);
  assert.deepEqual(decision.builds, []);
});

test("a build with no marker and no release counts as waiting, so a lost marker never uploads HEAD again", () => {
  const lost_marker = { ...settled, builds: [...settled.builds, { version: "1.0.2.11", run_id: 11, sha: HEAD }] };
  const decision = plan_beta(lost_marker);
  assert.deepEqual([decision.build, decision.fetch], [false, true]);
  assert.deepEqual(decision.pending, [{ version: "1.0.2.11", run_id: 11, sha: HEAD }]);
  assert.deepEqual(decision.builds, [{ version: "1.0.2.11", run_id: 11, sha: HEAD }]);
  // It counts toward the cap beside a marked upload, and a build that has its marker counts once.
  const crowded = {
    ...settled,
    markers: [...settled.markers, { version: "1.0.2.12", run_id: 12, sha: OLDER }],
    builds: [...settled.builds, { version: "1.0.2.11", run_id: 11, sha: OLD }, { version: "1.0.2.12", run_id: 12, sha: OLDER }],
  };
  assert.equal(plan_beta(crowded).pending.length, 2);
  assert.equal(plan_beta(crowded).build, false);
  // Once a newer beta is published, the unmarked build no longer waits.
  const superseded = { ...lost_marker, prereleases: [...settled.prereleases, { version: "1.0.2.12", target_sha: OLD }], channel_version: "1.0.2.12" };
  assert.deepEqual(plan_beta(superseded).pending, []);
});

test("BETA_PAUSED stops the nightly upload and fetch, even with a version waiting", () => {
  const decision = plan_beta({ ...settled, paused: true, markers: [...settled.markers, { version: "1.0.2.11", run_id: 11, sha: OLD }] });
  assert.equal(decision.build, false);
  assert.equal(decision.fetch, false);
});

test("a nightly on a HEAD that already has a beta uploads nothing and fetches only when something waits", () => {
  const published = { ...settled, prereleases: [...settled.prereleases, { version: "1.0.2.12", target_sha: HEAD }], channel_version: "1.0.2.12" };
  assert.deepEqual([plan_beta(published).build, plan_beta(published).fetch], [false, false]);
  const waiting = { ...published, markers: [...settled.markers, { version: "1.0.2.13", run_id: 13, sha: OLD }] };
  assert.deepEqual([plan_beta(waiting).build, plan_beta(waiting).fetch], [false, true]);
});

test("a nightly on a HEAD that waits at AMO uploads nothing and fetches", () => {
  const decision = plan_beta({ ...settled, markers: [...settled.markers, { version: "1.0.2.11", run_id: 11, sha: HEAD }] });
  assert.equal(decision.build, false);
  assert.equal(decision.fetch, true);
  assert.deepEqual(decision.pending.map((marker) => marker.version), ["1.0.2.11"]);
});

test("under the cap of 2, one waiting upload still lets the nightly upload, and two stop it while fetch runs", () => {
  const one = { ...settled, markers: [...settled.markers, { version: "1.0.2.11", run_id: 11, sha: OLD }] };
  assert.deepEqual([plan_beta(one).build, plan_beta(one).fetch], [true, true]);
  const two = { ...one, markers: [...one.markers, { version: "1.0.2.12", run_id: 12, sha: OLDER }] };
  const decision = plan_beta(two);
  assert.deepEqual([decision.build, decision.fetch], [false, true]);
  assert.match(decision.reason, /2 uploads already wait/);
});

test("a manual run uploads past the cap, a published HEAD and BETA_PAUSED, but not a HEAD that waits", () => {
  const crowded = {
    ...settled,
    event: "workflow_dispatch",
    paused: true,
    prereleases: [...settled.prereleases, { version: "1.0.2.10", target_sha: HEAD }],
    markers: [...settled.markers, { version: "1.0.2.11", run_id: 11, sha: OLD }, { version: "1.0.2.12", run_id: 12, sha: OLDER }],
  };
  assert.equal(plan_beta(crowded).build, true);
  assert.equal(plan_beta(crowded).fetch, true);
  // A dispatch queued behind a nightly that uploaded this HEAD finds its marker and only fetches.
  const head_waits = { ...settled, event: "workflow_dispatch", markers: [...settled.markers, { version: "1.0.2.11", run_id: 11, sha: HEAD }] };
  assert.deepEqual([plan_beta(head_waits).build, plan_beta(head_waits).fetch], [false, true]);
});

test("a check run never uploads, fetches only when something waits or the channel is behind, and obeys BETA_PAUSED", () => {
  const check = { ...settled, event: "check" };
  assert.deepEqual([plan_beta(check).build, plan_beta(check).fetch], [false, false]);
  const waiting = { ...check, markers: [...settled.markers, { version: "1.0.2.11", run_id: 11, sha: OLD }] };
  assert.deepEqual([plan_beta(waiting).build, plan_beta(waiting).fetch], [false, true]);
  const behind = { ...check, prereleases: [...settled.prereleases, { version: "1.0.2.11", target_sha: OLD }] };
  assert.deepEqual([plan_beta(behind).build, plan_beta(behind).fetch], [false, true]);
  assert.deepEqual([plan_beta({ ...waiting, paused: true }).build, plan_beta({ ...waiting, paused: true }).fetch], [false, false]);
});

test("a marker below the newest published beta no longer counts as waiting", () => {
  // 1.0.2.11 was rejected and 1.0.2.12 published, but the publish stopped before updates.json moved.
  const decision = plan_beta({
    ...settled,
    prereleases: [...settled.prereleases, { version: "1.0.2.12", target_sha: OLD }],
    markers: [...settled.markers, { version: "1.0.2.11", run_id: 11, sha: OLDER }, { version: "1.0.2.12", run_id: 12, sha: OLD }],
  });
  assert.deepEqual(decision.pending, []);
  assert.equal(decision.build, true);
});

test("a channel behind the newest prerelease sends the fetch job to repair it without a new upload", () => {
  const decision = plan_beta({ ...settled, prereleases: [...settled.prereleases, { version: "1.0.2.11", target_sha: HEAD }] });
  assert.equal(decision.build, false);
  assert.equal(decision.fetch, true);
  assert.deepEqual(decision.pending, []);
});

test("with no channel file every marker and build above nothing counts", () => {
  const upload = { version: "1.0.2.1", run_id: 1, sha: OLD };
  const decision = plan_beta({ ...settled, channel_version: "", prereleases: [], markers: [upload], builds: [upload] });
  assert.deepEqual(decision.pending, [upload]);
  assert.deepEqual(decision.builds, [upload]);
  assert.equal(decision.build, true);
});

test("versions compare by number across a base bump", () => {
  const decision = plan_beta({ ...settled, channel_version: "1.0.2.130", prereleases: [], markers: [{ version: "1.0.3.5", run_id: 5, sha: OLD }, { version: "1.0.2.99", run_id: 4, sha: OLD }] });
  assert.deepEqual(decision.pending.map((marker) => marker.version), ["1.0.3.5"]);
});

test("betas of a bumped middle number sort above every beta of the old base", () => {
  const old_base = { version: "1.0.3.900", run_id: 900, sha: OLD };
  const first_minor = { version: "1.1.0.5", run_id: 5, sha: OLD };
  const decision = plan_beta({ ...settled, channel_version: old_base.version, prereleases: [], markers: [first_minor, old_base], builds: [] });
  assert.deepEqual(decision.pending.map((marker) => marker.version), ["1.1.0.5"]);
  // Once 1.1.0.5 is published, an older base's upload is superseded and waits for nothing.
  const published = plan_beta({ ...settled, channel_version: "1.1.0.5", prereleases: [{ version: "1.1.0.5", target_sha: OLD }], markers: [first_minor, { version: "1.0.3.901", run_id: 901, sha: OLDER }], builds: [] });
  assert.deepEqual(published.pending, []);
});

test("the API rows keep only beta prereleases and live main artifacts", () => {
  assert.deepEqual(
    parse_prereleases([
      { tag_name: "v1.0.2.4", target_commitish: OLD, prerelease: true },
      { tag_name: "v1.0.2", target_commitish: OLD, prerelease: false },
      { tag_name: "beta-channel", target_commitish: OLD, prerelease: true },
      { tag_name: "v1.0.2.5", target_commitish: OLD, prerelease: false },
    ]),
    [{ version: "1.0.2.4", target_sha: OLD }],
  );
  const rows = [
    { name: "amo-upload-1.0.2.4", expired: false, run_id: 4, head_sha: OLD, head_branch: "main" },
    { name: "amo-upload-1.0.2.5", expired: true, run_id: 5, head_sha: OLD, head_branch: "main" },
    { name: "amo-upload-1.0.2.6", expired: false, run_id: 6, head_sha: OLD, head_branch: "feature" },
    { name: "build-1.0.2.4", expired: false, run_id: 4, head_sha: OLD, head_branch: "main" },
    { name: "signed-xpi-1.0.2.4", expired: false, run_id: 4, head_sha: OLD, head_branch: "main" },
    { name: "amo-upload-dev", expired: false, run_id: 7, head_sha: OLD, head_branch: "main" },
  ];
  assert.deepEqual(parse_run_artifacts(rows, "amo-upload-"), [{ version: "1.0.2.4", run_id: 4, sha: OLD }]);
  assert.deepEqual(parse_run_artifacts(rows, "build-"), [{ version: "1.0.2.4", run_id: 4, sha: OLD }]);
});

test("the command writes the outputs the workflow reads and refuses a bad base version", (t) => {
  const dir = make_tmp_dir("desertfox-beta-plan-", t);
  const releases = join(dir, "releases.ndjson");
  const artifacts = join(dir, "artifacts.ndjson");
  const output = join(dir, "output");
  writeFileSync(releases, `${JSON.stringify({ tag_name: "v1.0.2.10", target_commitish: OLD, prerelease: true })}\n`);
  writeFileSync(artifacts, `${JSON.stringify({ name: "amo-upload-1.0.2.11", expired: false, run_id: 11, head_sha: OLD, head_branch: "main" })}\n`);
  const args = ["--releases", releases, "--artifacts", artifacts, "--channel-version", "1.0.2.10", "--run-number", "12", "--event", "schedule", "--head-sha", HEAD, "--paused", ""];
  const ok = spawnSync(process.execPath, ["--no-warnings", script, ...args, "--base", "1.0.2"], { encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: output } });
  assert.equal(ok.status, 0, ok.stderr);
  const lines = readFileSync(output, "utf8").trim().split("\n");
  assert.deepEqual(lines, [
    "build=true",
    "version=1.0.2.12",
    "fetch=true",
    `pending=[{"version":"1.0.2.11","run_id":11,"sha":"${OLD}"}]`,
    "builds=[]",
    "channel_version=1.0.2.10",
  ]);
  const bumped = spawnSync(process.execPath, ["--no-warnings", script, ...args, "--base", "1.1.0"], { encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: join(dir, "output_bumped") } });
  assert.equal(bumped.status, 0, bumped.stderr);
  assert.match(readFileSync(join(dir, "output_bumped"), "utf8"), /^version=1\.1\.0\.12$/m);
  const bad = spawnSync(process.execPath, ["--no-warnings", script, ...args, "--base", "1.0.2-rc"], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /not a stable x\.y\.z/);
});
