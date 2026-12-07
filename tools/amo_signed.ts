// Finds the newest beta that AMO approved and the channel has not caught up with, and downloads its signed xpi for the publish job.
// The beta workflow's fetch job runs it with the AMO key. It imports nothing from npm, so that job installs no package and runs no build.
// Usage: node tools/amo_signed.ts --channel-version <v or ""> --builds '<json>' [--this-run-build <v> --run-id <id> --head-sha <sha>] [--poll-version <v>] [--out-dir web-ext-artifacts]
// Env: WEB_EXT_API_KEY and WEB_EXT_API_SECRET (the AMO JWT issuer and secret), AMO_API_BASE (a local stub in tests), AMO_DRY_RUN=1 (read AMO, download nothing).
// Writes version, source_run_id and source_sha to $GITHUB_OUTPUT and a table of every candidate to $GITHUB_STEP_SUMMARY.
// Exits 1 when a candidate is rejected or waits past STUCK_LIMIT_MS, but only after the approved xpi is saved, so the publish job still runs.

import { createHash, createHmac, getHashes, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { compare_release_versions, parse_release_version } from "../src/shared/host_version.ts";
import { version_above, type RunArtifact } from "./beta_plan.ts";

export const AMO_API_BASE = "https://addons.mozilla.org/api/v5/";
export const ADDON_GUID = "desertfox@uhs-robert";
// Betas took 2 to 6 minutes to approve. A slower one is published by the next nightly, and a longer poll holds the workflow's queue.
export const POLL_LIMIT_MS = 15 * 60_000;
export const POLL_INTERVAL_MS = 30_000;
export const STUCK_LIMIT_MS = 48 * 3_600_000;
// AMO refuses a token that lives longer than 5 minutes. A fresh token per request keeps a 15-minute poll valid.
const JWT_LIFETIME_S = 60;

export type AmoStatus = "public" | "unreviewed" | "disabled" | string;
export type AmoVersion = { id: number; version: string; status: AmoStatus; url: string; hash: string; created: string };

function base64url(data: string | Buffer): string {
  return Buffer.from(data).toString("base64url");
}

export function encode_jwt(payload: Record<string, unknown>, secret: string): string {
  const signing_input = `${base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${base64url(JSON.stringify(payload))}`;
  return `${signing_input}.${createHmac("sha256", secret).update(signing_input).digest("base64url")}`;
}

export function amo_jwt(key: string, secret: string, now_ms: number, jti: string = randomUUID()): string {
  const iat = Math.floor(now_ms / 1000);
  return encode_jwt({ iss: key, jti, iat, exp: iat + JWT_LIFETIME_S }, secret);
}

export function parse_versions(body: unknown): AmoVersion[] {
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) throw new Error("the AMO version list has no results array");
  return results.flatMap((row) => {
    const { id, version, file } = row as { id?: unknown; version?: unknown; file?: { status?: unknown; url?: unknown; hash?: unknown; created?: unknown } };
    if (typeof version !== "string" || typeof file?.status !== "string") return [];
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    return [{ id: typeof id === "number" ? id : 0, version, status: file.status, url: text(file.url), hash: text(file.hash), created: text(file.created) }];
  });
}

export type Candidate = { version: AmoVersion; note: string };
export type Choice = { pick: { version: AmoVersion; build: RunArtifact } | undefined; candidates: Candidate[]; warnings: string[]; alarms: string[] };

function newest_first(a: AmoVersion, b: AmoVersion): number {
  return compare_release_versions(parse_release_version(b.version)!, parse_release_version(a.version)!);
}

// Betas above the channel, newest first. AMO lists the stable versions too, and a beta at or below the channel is published or superseded.
export function beta_candidates(versions: AmoVersion[], channel_version: string): AmoVersion[] {
  return versions.filter((entry) => parse_release_version(entry.version)?.beta !== undefined && version_above(entry.version, channel_version)).sort(newest_first);
}

// The highest approved beta with a build to publish it from. A version whose build artifact expired cannot be published, so the next lower one gets its turn.
export function choose_version(versions: AmoVersion[], channel_version: string, builds: RunArtifact[], now_ms: number): Choice {
  const choice: Choice = { pick: undefined, candidates: [], warnings: [], alarms: [] };
  for (const version of beta_candidates(versions, channel_version)) {
    const note = (text: string) => choice.candidates.push({ version, note: text });
    if (version.status === "public") {
      const build = builds.find((entry) => entry.version === version.version);
      if (choice.pick !== undefined) note("approved, older than the pick");
      else if (build === undefined) {
        note("approved, no build artifact, skipped");
        choice.warnings.push(`${version.version} is approved, but its build-${version.version} artifact is missing or expired, so it cannot be published.`);
      } else {
        choice.pick = { version, build };
        note(`approved, publishing from run ${build.run_id}`);
      }
    } else if (version.status === "disabled") {
      note("rejected or disabled");
      choice.alarms.push(`${version.version} was rejected or disabled at AMO.`);
    } else if (version.status === "unreviewed") {
      const waited_ms = now_ms - Date.parse(version.created);
      const hours = Number.isNaN(waited_ms) ? "unknown" : (waited_ms / 3_600_000).toFixed(1);
      note(`waiting for review, ${hours} h`);
      if (waited_ms > STUCK_LIMIT_MS) choice.alarms.push(`${version.version} has waited for review for ${hours} hours.`);
    } else note(version.status);
  }
  return choice;
}

const HEX_LENGTH_ALGORITHM: Record<number, string> = { 64: "sha256", 128: "sha512" };

// AMO documents `file.hash` without its format. It has been `sha256:<hex>`. A bare hex string is read by its length.
export function hash_matches(bytes: Uint8Array, expected: string): boolean {
  const prefixed = /^([a-z0-9-]+):([0-9a-f]+)$/i.exec(expected);
  const algorithm = prefixed ? prefixed[1]!.toLowerCase() : HEX_LENGTH_ALGORITHM[expected.length];
  const hex = prefixed ? prefixed[2]! : expected;
  if (algorithm === undefined || !/^[0-9a-f]+$/i.test(hex) || !getHashes().includes(algorithm)) throw new Error(`AMO gave the file hash '${expected}' in a form this script does not know`);
  return createHash(algorithm).update(bytes).digest("hex") === hex.toLowerCase();
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

// Reads one file from a zip with node built-ins only. An xpi is a plain zip, stored or deflated, without zip64.
export function read_zip_entry(zip: Buffer, wanted: string): Buffer | undefined {
  let eocd = -1;
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 0xffff); at--) {
    if (zip.readUInt32LE(at) === EOCD_SIGNATURE) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) throw new Error("the xpi is not a zip");
  const entries = zip.readUInt16LE(eocd + 10);
  let at = zip.readUInt32LE(eocd + 16);
  for (let index = 0; index < entries; index++) {
    if (zip.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw new Error("the xpi has a broken zip directory");
    const method = zip.readUInt16LE(at + 10);
    const compressed_size = zip.readUInt32LE(at + 20);
    const name_length = zip.readUInt16LE(at + 28);
    const record_length = 46 + name_length + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    if (zip.toString("utf8", at + 46, at + 46 + name_length) === wanted) {
      if (zip.readUInt32LE(local) !== LOCAL_SIGNATURE) throw new Error("the xpi has a broken zip entry");
      const data_start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(data_start, data_start + compressed_size);
      if (method === 0) return data;
      if (method === 8) return inflateRawSync(data);
      throw new Error(`the xpi stores ${wanted} with zip method ${method}`);
    }
    at += record_length;
  }
  return undefined;
}

export function check_signed_xpi(bytes: Buffer, version: AmoVersion): void {
  if (!hash_matches(bytes, version.hash)) throw new Error(`the downloaded xpi of ${version.version} does not match the hash AMO gives, so it is refused`);
  const manifest = read_zip_entry(bytes, "manifest.json");
  if (manifest === undefined) throw new Error(`the downloaded xpi of ${version.version} has no manifest.json`);
  const manifest_version = (JSON.parse(manifest.toString("utf8")) as { version?: unknown }).version;
  if (manifest_version !== version.version) throw new Error(`the downloaded xpi of ${version.version} holds version ${String(manifest_version)}, so it is refused`);
}

export type FetchOptions = {
  api_base: string;
  key: string;
  secret: string;
  channel_version: string;
  builds: RunArtifact[];
  poll_version: string;
  out_dir: string;
  dry_run: boolean;
  fetch: typeof globalThis.fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
};

export type FetchResult = { published: { version: string; run_id: number; sha: string; path: string } | undefined; summary: string; alarms: string[] };

export async function fetch_signed(options: FetchOptions): Promise<FetchResult> {
  const auth = () => ({ Authorization: `JWT ${amo_jwt(options.key, options.secret, options.now())}` });
  const list_url = new URL(`addons/addon/${ADDON_GUID}/versions/?filter=all_with_unlisted`, options.api_base);
  const list = async () => {
    const response = await options.fetch(list_url, { headers: auth() });
    if (!response.ok) throw new Error(`AMO answered ${response.status} to the version list`);
    return parse_versions(await response.json());
  };

  const started = options.now();
  let versions = await list();
  // Only this run's own upload is worth the wait: an older one that is still unreviewed has had a nightly already.
  const waits_for_this_run = () => {
    const newest = beta_candidates(versions, options.channel_version)[0];
    return newest !== undefined && newest.version === options.poll_version && newest.status === "unreviewed";
  };
  while (options.poll_version !== "" && waits_for_this_run() && options.now() - started < POLL_LIMIT_MS) {
    options.log(`${options.poll_version} waits for review, checking again in ${POLL_INTERVAL_MS / 1000} s.`);
    await options.sleep(POLL_INTERVAL_MS);
    versions = await list();
  }
  if (options.poll_version !== "" && waits_for_this_run()) options.log(`${options.poll_version} still waits after ${POLL_LIMIT_MS / 60_000} minutes. A later nightly publishes it once it is approved.`);

  const choice = choose_version(versions, options.channel_version, options.builds, options.now());
  for (const warning of choice.warnings) options.log(`::warning::${warning}`);
  const rows = choice.candidates.map(({ version, note }) => `| ${version.version} | ${version.status} | ${note} |`);
  const summary = [
    `Channel version: ${options.channel_version || "none"}`,
    "",
    ...(rows.length === 0 ? ["No beta above the channel version is at AMO."] : ["| Version | AMO status | Here |", "| --- | --- | --- |", ...rows]),
    "",
  ].join("\n");

  const { pick } = choice;
  if (pick === undefined || options.dry_run) {
    if (pick !== undefined) options.log(`dry run: would download ${pick.version.version} and publish it from run ${pick.build.run_id}.`);
    return { published: undefined, summary, alarms: choice.alarms };
  }
  // AMO serves an unlisted file only to its author, so the token goes along. A cross-origin redirect drops it.
  const response = await options.fetch(new URL(pick.version.url), { headers: auth() });
  if (!response.ok) throw new Error(`AMO answered ${response.status} to the download of ${pick.version.version}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  check_signed_xpi(bytes, pick.version);
  mkdirSync(options.out_dir, { recursive: true });
  const path = join(options.out_dir, `desertfox-${pick.version.version}.xpi`);
  writeFileSync(path, bytes);
  options.log(`Saved ${path}.`);
  return { published: { version: pick.version.version, run_id: pick.build.run_id, sha: pick.build.sha, path }, summary, alarms: choice.alarms };
}

function parse_builds(text: string): RunArtifact[] {
  const parsed = JSON.parse(text) as unknown;
  if (!Array.isArray(parsed)) throw new Error("--builds is not a JSON array");
  return parsed.map((entry) => {
    const { version, run_id, sha } = entry as Partial<RunArtifact>;
    if (typeof version !== "string" || typeof run_id !== "number" || typeof sha !== "string") throw new Error(`--builds holds a bad entry: ${JSON.stringify(entry)}`);
    return { version, run_id, sha };
  });
}

async function main(argv: string[]) {
  const option = (name: string, fallback?: string) => {
    const at = argv.indexOf(`--${name}`);
    const value = at >= 0 ? argv[at + 1] : fallback;
    if (value === undefined) {
      console.error(`amo_signed: --${name} is missing.`);
      process.exit(2);
    }
    return value;
  };
  const key = process.env.WEB_EXT_API_KEY ?? "";
  const secret = process.env.WEB_EXT_API_SECRET ?? "";
  if (key === "" || secret === "") throw new Error("amo_signed needs WEB_EXT_API_KEY and WEB_EXT_API_SECRET (the AMO JWT issuer and secret) in the environment.");
  const builds = parse_builds(option("builds", "[]"));
  // This run's build exists only after the plan job listed the artifacts, so the workflow names it apart.
  const this_run_build = option("this-run-build", "");
  if (this_run_build !== "") builds.push({ version: this_run_build, run_id: Number(option("run-id")), sha: option("head-sha") });

  const result = await fetch_signed({
    api_base: process.env.AMO_API_BASE || AMO_API_BASE,
    key,
    secret,
    channel_version: option("channel-version"),
    builds,
    poll_version: option("poll-version", ""),
    out_dir: option("out-dir", "web-ext-artifacts"),
    dry_run: process.env.AMO_DRY_RUN === "1",
    fetch: globalThis.fetch,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => console.log(line),
  });
  console.log(result.summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result.summary}\n`);
  if (result.published) {
    const { version, run_id, sha } = result.published;
    const outputs = `version=${version}\nsource_run_id=${run_id}\nsource_sha=${sha}\n`;
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputs);
    else process.stdout.write(outputs);
  }
  if (result.alarms.length > 0) {
    for (const alarm of result.alarms) console.error(`::error::${alarm}`);
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
