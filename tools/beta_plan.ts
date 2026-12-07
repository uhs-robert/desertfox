// Decides what one run of the beta workflow does: upload a new beta for HEAD or not, and whether the fetch job looks for an approved version to publish.
// The plan job runs it with no token: a gh step before it writes the release and artifact lists to files.
// Usage: node tools/beta_plan.ts --releases releases.ndjson --artifacts artifacts.ndjson --channel-version <v or ""> --base <x.y.z> --run-number <n> --event <schedule|check|workflow_dispatch> --head-sha <sha> [--paused <text>]
// Writes build, version, fetch, pending, builds and channel_version to $GITHUB_OUTPUT (or stdout without it).

import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compare_release_versions, parse_release_version } from "../src/shared/host_version.ts";

// Past this many uploads waiting at AMO, the nightly stops adding more. One newer build can still go up while an older one waits.
export const PENDING_CAP = 2;

export type Prerelease = { version: string; target_sha: string };
// One run artifact: an `amo-upload-<v>` marker or a `build-<v>` build, with the run that made it.
export type RunArtifact = { version: string; run_id: number; sha: string };

export type PlanInput = {
  event: string;
  paused: boolean;
  head_sha: string;
  channel_version: string;
  prereleases: Prerelease[];
  markers: RunArtifact[];
  builds: RunArtifact[];
  cap?: number;
};

export type PlanDecision = {
  build: boolean;
  fetch: boolean;
  pending: RunArtifact[];
  builds: RunArtifact[];
  reason: string;
};

// An empty floor is a channel with no updates.json yet, so every beta is above it.
export function version_above(version: string, floor: string): boolean {
  const parsed = parse_release_version(version);
  if (parsed === undefined) return false;
  const floor_parsed = parse_release_version(floor);
  return floor_parsed === undefined || compare_release_versions(parsed, floor_parsed) > 0;
}

export function newest_version(versions: string[]): string {
  return versions.reduce((newest, version) => (version_above(version, newest) ? version : newest), "");
}

export function plan_beta(input: PlanInput): PlanDecision {
  const cap = input.cap ?? PENDING_CAP;
  const published = new Set(input.prereleases.map((release) => release.version));
  const newest_published = newest_version([...published]);
  // An upload below the newest published beta was superseded (or rejected) and waits for nothing.
  const still_waits = (upload: RunArtifact) =>
    version_above(upload.version, input.channel_version) && !published.has(upload.version) && !version_above(newest_published, upload.version);
  const marked = new Set(input.markers.map((marker) => marker.version));
  const builds = input.builds.filter((build) => version_above(build.version, input.channel_version));
  // A build with no marker may have reached AMO in a run whose marker upload failed. Counting it as waiting keeps the next nightly from uploading the same HEAD again, and the fetch job asks AMO about it.
  const unmarked_builds = builds.filter((build) => !marked.has(build.version) && still_waits(build));
  const pending = [...input.markers.filter(still_waits), ...unmarked_builds];
  // A publish that made the release but never moved updates.json leaves the channel behind. The fetch job repairs it from the release that exists.
  const channel_behind = newest_published !== "" && version_above(newest_published, input.channel_version);
  const fetch = pending.length > 0 || channel_behind;
  const decide = (build: boolean, reason: string): PlanDecision => ({ build, fetch, pending, builds, reason });

  const head_waits = pending.some((marker) => marker.sha === input.head_sha);
  if (input.event === "workflow_dispatch") {
    if (head_waits) return decide(false, `${input.head_sha} already waits at AMO, so this run uploads nothing.`);
    return decide(true, "A manual run uploads HEAD.");
  }
  if (input.paused) return { build: false, fetch: false, pending, builds, reason: "BETA_PAUSED is set, so the scheduled run uploads and fetches nothing." };
  if (input.event === "check") return decide(false, "A check run uploads nothing. It only publishes a version that AMO approved.");
  if (head_waits) return decide(false, `${input.head_sha} already waits at AMO, so the nightly run uploads nothing.`);
  if (input.prereleases.some((release) => release.target_sha === input.head_sha)) return decide(false, `${input.head_sha} already has a beta, so the nightly run uploads nothing.`);
  if (pending.length >= cap) return decide(false, `${pending.length} uploads already wait at AMO (cap ${cap}), so the nightly run uploads nothing.`);
  return decide(true, "HEAD has no beta, so the nightly run uploads it.");
}

const BETA_TAG = /^v([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)$/;

// One JSON object per line, as `gh api --paginate --jq` writes them.
function read_ndjson(path: string): unknown[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as unknown);
}

// Lines of `{tag_name, target_commitish, prerelease}` from the releases API.
export function parse_prereleases(rows: unknown[]): Prerelease[] {
  return rows.flatMap((row) => {
    const { tag_name, target_commitish, prerelease } = row as { tag_name?: unknown; target_commitish?: unknown; prerelease?: unknown };
    const match = typeof tag_name === "string" ? BETA_TAG.exec(tag_name) : null;
    if (prerelease !== true || !match || typeof target_commitish !== "string") return [];
    return [{ version: match[1]!, target_sha: target_commitish }];
  });
}

// Lines of `{name, expired, run_id, head_sha, head_branch}` from the artifacts API. An expired artifact cannot be downloaded, and only main builds betas.
export function parse_run_artifacts(rows: unknown[], prefix: "amo-upload-" | "build-"): RunArtifact[] {
  return rows.flatMap((row) => {
    const { name, expired, run_id, head_sha, head_branch } = row as { name?: unknown; expired?: unknown; run_id?: unknown; head_sha?: unknown; head_branch?: unknown };
    if (typeof name !== "string" || !name.startsWith(prefix) || expired !== false || head_branch !== "main") return [];
    const version = name.slice(prefix.length);
    if (parse_release_version(version)?.beta === undefined || typeof run_id !== "number" || typeof head_sha !== "string") return [];
    return [{ version, run_id, sha: head_sha }];
  });
}

// Reads `--name value` from argv. A missing option without a fallback stops the tool with exit 2.
export function option_reader(argv: string[], tool: string) {
  return (name: string, fallback?: string): string => {
    const at = argv.indexOf(`--${name}`);
    const value = at >= 0 ? argv[at + 1] : fallback;
    if (value === undefined) {
      console.error(`${tool}: --${name} is missing.`);
      process.exit(2);
    }
    return value;
  };
}

function main(argv: string[]) {
  const option = option_reader(argv, "beta_plan");
  const base = option("base");
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(base)) throw new Error(`package.json holds '${base}', not a stable x.y.z version.`);
  const artifacts = read_ndjson(option("artifacts"));
  const decision = plan_beta({
    event: option("event"),
    paused: option("paused", "") !== "",
    head_sha: option("head-sha"),
    channel_version: option("channel-version"),
    prereleases: parse_prereleases(read_ndjson(option("releases"))),
    markers: parse_run_artifacts(artifacts, "amo-upload-"),
    builds: parse_run_artifacts(artifacts, "build-"),
  });
  console.log(decision.reason);
  if (decision.pending.length > 0) console.log(`Waiting at AMO: ${decision.pending.map((marker) => marker.version).join(", ")}.`);
  const outputs = [
    `build=${decision.build}`,
    `version=${base}.${option("run-number")}`,
    `fetch=${decision.fetch}`,
    `pending=${JSON.stringify(decision.pending)}`,
    `builds=${JSON.stringify(decision.builds)}`,
    `channel_version=${option("channel-version")}`,
  ].join("\n");
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${outputs}\n`);
  else console.log(outputs);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
