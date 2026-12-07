import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import {
  amo_jwt,
  choose_version,
  encode_jwt,
  fetch_signed,
  hash_matches,
  parse_versions,
  POLL_LIMIT_MS,
  STUCK_LIMIT_MS,
  type AmoVersion,
  type FetchOptions,
} from "../../tools/amo_signed.ts";
import type { RunArtifact } from "../../tools/beta_plan.ts";
import { make_tmp_dir } from "../support/tmp_dir.ts";

const script = new URL("../../tools/amo_signed.ts", import.meta.url).pathname;
const NOW = Date.parse("2026-12-07T12:00:00Z");
const SHA = "a".repeat(40);

// A minimal zip writer that unzip accepts: one stored or deflated entry per file.
function make_zip(files: Record<string, string>, deflate = true): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const data = deflate ? deflateRawSync(raw) : raw;
    const name_bytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name_bytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc32(raw), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name_bytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name_bytes, data);
    centrals.push(central, name_bytes);
    offset += local.length + name_bytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const xpi_of = (version: string) => make_zip({ "META-INF/cose.sig": "sig", "manifest.json": JSON.stringify({ version }) });
const sha256 = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

function amo_version(version: string, status: string, overrides: Partial<{ hash: string; created: string; url: string }> = {}) {
  const hours_ago = overrides.created ?? new Date(NOW - 3_600_000).toISOString();
  return {
    id: Number(version.split(".")[3]),
    version,
    file: { status, url: overrides.url ?? `https://amo.invalid/files/desertfox-${version}.xpi`, hash: overrides.hash ?? sha256(xpi_of(version)), created: hours_ago },
  };
}

const as_versions = (rows: ReturnType<typeof amo_version>[]): AmoVersion[] => parse_versions({ results: rows });
const build = (version: string, run_id = Number(version.split(".")[3])): RunArtifact => ({ version, run_id, sha: SHA });

test("an HS256 token matches the published jwt.io vector", () => {
  const token = encode_jwt({ sub: "1234567890", name: "John Doe", iat: 1516239022 }, "your-256-bit-secret");
  assert.equal(token, "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c");
});

test("the AMO token carries iss, jti, iat and a short exp, signed with the secret", () => {
  const token = amo_jwt("user:12345:67", "the-secret", NOW + 999, "fixed-jti");
  const [header, payload, signature] = token.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header!, "base64url").toString()), { alg: "HS256", typ: "JWT" });
  const iat = NOW / 1000;
  assert.deepEqual(JSON.parse(Buffer.from(payload!, "base64url").toString()), { iss: "user:12345:67", jti: "fixed-jti", iat, exp: iat + 60 });
  assert.equal(signature, createHmac("sha256", "the-secret").update(`${header}.${payload}`).digest("base64url"));
  assert.notEqual(amo_jwt("k", "s", NOW).split(".")[1], amo_jwt("k", "s", NOW).split(".")[1], "each token has its own jti");
});

test("of two waiting versions, nothing is picked and neither alarms before 48 hours", () => {
  const choice = choose_version(as_versions([amo_version("1.0.2.12", "unreviewed"), amo_version("1.0.2.11", "unreviewed")]), "1.0.2.10", [build("1.0.2.11"), build("1.0.2.12")], NOW);
  assert.equal(choice.pick, undefined);
  assert.deepEqual(choice.alarms, []);
  assert.equal(choice.candidates.length, 2);
});

test("an older approved version is picked while a newer one waits", () => {
  const choice = choose_version(as_versions([amo_version("1.0.2.12", "unreviewed"), amo_version("1.0.2.11", "public")]), "1.0.2.10", [build("1.0.2.11"), build("1.0.2.12")], NOW);
  assert.equal(choice.pick?.version.version, "1.0.2.11");
  assert.equal(choice.pick?.build.run_id, 11);
});

test("the highest approved version wins, and a rejected one is never picked and alarms", () => {
  const choice = choose_version(
    as_versions([amo_version("1.0.2.13", "disabled"), amo_version("1.0.2.12", "public"), amo_version("1.0.2.11", "public")]),
    "1.0.2.10",
    [build("1.0.2.11"), build("1.0.2.12"), build("1.0.2.13")],
    NOW,
  );
  assert.equal(choice.pick?.version.version, "1.0.2.12");
  assert.deepEqual(choice.alarms, ["1.0.2.13 was rejected or disabled at AMO."]);
});

test("versions at or below the channel, stable versions and a rejected one below the channel are left alone", () => {
  const choice = choose_version(
    as_versions([amo_version("1.0.2.10", "public"), amo_version("1.0.2.9", "disabled"), { ...amo_version("1.0.2.8", "public"), version: "1.0.2" }]),
    "1.0.2.10",
    [build("1.0.2.10")],
    NOW,
  );
  assert.equal(choice.pick, undefined);
  assert.deepEqual(choice.candidates, []);
  assert.deepEqual(choice.alarms, []);
});

test("an approved version whose build artifact expired is skipped with a warning for the next lower one", () => {
  const choice = choose_version(as_versions([amo_version("1.0.2.12", "public"), amo_version("1.0.2.11", "public")]), "1.0.2.10", [build("1.0.2.11")], NOW);
  assert.equal(choice.pick?.version.version, "1.0.2.11");
  assert.match(choice.warnings.join(), /1\.0\.2\.12 is approved, but its build-1\.0\.2\.12 artifact is missing or expired/);
});

test("a version waiting longer than 48 hours alarms", () => {
  const stuck = amo_version("1.0.2.11", "unreviewed", { created: new Date(NOW - STUCK_LIMIT_MS - 60_000).toISOString() });
  const fresh = amo_version("1.0.2.12", "unreviewed", { created: new Date(NOW - STUCK_LIMIT_MS + 60_000).toISOString() });
  const choice = choose_version(as_versions([fresh, stuck]), "1.0.2.10", [], NOW);
  assert.deepEqual(choice.alarms, ["1.0.2.11 has waited for review for 48.0 hours."]);
});

test("a waiting version with no readable upload time alarms, because its hold cannot be checked", () => {
  const no_time = amo_version("1.0.2.11", "unreviewed", { created: "" });
  const bad_time = amo_version("1.0.2.12", "unreviewed", { created: "yesterday-ish" });
  const choice = choose_version(as_versions([bad_time, no_time]), "1.0.2.10", [], NOW);
  assert.deepEqual(choice.alarms, [
    "1.0.2.12 waits for review, but AMO gave no readable upload time, so the 48-hour check cannot run.",
    "1.0.2.11 waits for review, but AMO gave no readable upload time, so the 48-hour check cannot run.",
  ]);
});

test("the file hash is read as sha256:<hex>, another algorithm prefix or bare hex", () => {
  const bytes = Buffer.from("xpi");
  const hex = createHash("sha256").update(bytes).digest("hex");
  assert.equal(hash_matches(bytes, `sha256:${hex}`), true);
  assert.equal(hash_matches(bytes, `SHA256:${hex.toUpperCase()}`), true);
  assert.equal(hash_matches(bytes, hex), true);
  assert.equal(hash_matches(bytes, `sha512:${createHash("sha512").update(bytes).digest("hex")}`), true);
  assert.equal(hash_matches(bytes, `sha256:${"0".repeat(64)}`), false);
  assert.throws(() => hash_matches(bytes, ""), /form this script does not know/);
  assert.throws(() => hash_matches(bytes, "md9:abc"), /form this script does not know/);
});

type Served = { versions: () => object[]; files: Record<string, Buffer> };

// Stands in for the AMO API in memory: the version list and the file downloads, with every request recorded.
function fake_amo(served: Served, clock: { now: number }) {
  const requests: { url: string; authorization: string | null }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({ url: url.href, authorization: new Headers(init?.headers).get("authorization") });
    if (url.pathname.endsWith("/versions/")) return Response.json({ count: 0, results: served.versions() });
    const file = served.files[url.pathname.split("/").pop()!];
    return file ? new Response(new Uint8Array(file)) : new Response("missing", { status: 404 });
  }) as typeof globalThis.fetch;
  const options = (out_dir: string, overrides: Partial<FetchOptions> = {}): FetchOptions => ({
    api_base: "https://amo.invalid/api/v5/",
    key: "user:1:2",
    secret: "secret",
    channel_version: "1.0.2.10",
    builds: [build("1.0.2.11"), build("1.0.2.12")],
    pending: [],
    poll_version: "",
    out_dir,
    dry_run: false,
    fetch,
    now: () => clock.now,
    sleep: async (ms) => {
      clock.now += ms;
    },
    log: () => undefined,
    ...overrides,
  });
  return { requests, options };
}

test("the poll waits for this run's upload and stops at 15 minutes", async (t) => {
  const dir = make_tmp_dir("desertfox-amo-signed-", t);
  const clock = { now: NOW };
  const served: Served = { versions: () => [amo_version("1.0.2.12", "unreviewed"), amo_version("1.0.2.11", "public")], files: { "desertfox-1.0.2.11.xpi": xpi_of("1.0.2.11") } };
  const amo = fake_amo(served, clock);
  const result = await fetch_signed(amo.options(dir, { poll_version: "1.0.2.12" }));
  assert.equal(clock.now - NOW, POLL_LIMIT_MS);
  assert.equal(amo.requests.filter((request) => request.url.includes("/versions/")).length, POLL_LIMIT_MS / 30_000 + 1);
  assert.equal(result.published?.version, "1.0.2.11", "the older approved version is published after the poll");
});

test("the poll ends as soon as this run's upload is approved, and that version is published", async (t) => {
  const dir = make_tmp_dir("desertfox-amo-signed-", t);
  const clock = { now: NOW };
  const served: Served = {
    versions: () => [amo_version("1.0.2.12", clock.now - NOW >= 90_000 ? "public" : "unreviewed")],
    files: { "desertfox-1.0.2.12.xpi": xpi_of("1.0.2.12") },
  };
  const amo = fake_amo(served, clock);
  const result = await fetch_signed(amo.options(dir, { poll_version: "1.0.2.12" }));
  assert.equal(clock.now - NOW, 90_000);
  assert.deepEqual(result.published, { version: "1.0.2.12", run_id: 12, sha: SHA, path: join(dir, "desertfox-1.0.2.12.xpi") });
  assert.deepEqual(readFileSync(join(dir, "desertfox-1.0.2.12.xpi")), xpi_of("1.0.2.12"));
  assert.ok(amo.requests.every((request) => request.authorization?.startsWith("JWT ")), "every request, the download too, carries the token");
});

test("no poll for an older unreviewed version, a version from another run or without a poll version", async (t) => {
  const dir = make_tmp_dir("desertfox-amo-signed-", t);
  const clock = { now: NOW };
  const amo = fake_amo({ versions: () => [amo_version("1.0.2.12", "unreviewed")], files: {} }, clock);
  await fetch_signed(amo.options(dir, { poll_version: "1.0.2.13" }));
  await fetch_signed(amo.options(dir));
  assert.equal(clock.now, NOW);
});

test("a hash mismatch and a manifest that names another version are refused and save nothing", async (t) => {
  const dir = make_tmp_dir("desertfox-amo-signed-", t);
  const clock = { now: NOW };
  const wrong_hash = fake_amo({ versions: () => [amo_version("1.0.2.11", "public", { hash: `sha256:${"0".repeat(64)}` })], files: { "desertfox-1.0.2.11.xpi": xpi_of("1.0.2.11") } }, clock);
  await assert.rejects(fetch_signed(wrong_hash.options(dir)), /does not match the hash AMO gives/);
  const other = xpi_of("1.0.2.9");
  const wrong_manifest = fake_amo({ versions: () => [amo_version("1.0.2.11", "public", { hash: sha256(other) })], files: { "desertfox-1.0.2.11.xpi": other } }, clock);
  await assert.rejects(fetch_signed(wrong_manifest.options(dir)), /holds manifest version 1\.0\.2\.9/);
  assert.equal(existsSync(join(dir, "desertfox-1.0.2.11.xpi")), false);
});

test("a second run for a version the channel already names finds nothing to publish", async (t) => {
  const dir = make_tmp_dir("desertfox-amo-signed-", t);
  const amo = fake_amo({ versions: () => [amo_version("1.0.2.11", "public")], files: { "desertfox-1.0.2.11.xpi": xpi_of("1.0.2.11") } }, { now: NOW });
  const result = await fetch_signed(amo.options(dir, { channel_version: "1.0.2.11" }));
  assert.equal(result.published, undefined);
  assert.equal(amo.requests.length, 1, "only the list, no download");
});

test("an orphan upload with no marker is published from AMO when its build exists", async (t) => {
  const dir = make_tmp_dir("desertfox-amo-signed-", t);
  const amo = fake_amo({ versions: () => [amo_version("1.0.2.12", "unreviewed"), amo_version("1.0.2.11", "public")], files: { "desertfox-1.0.2.11.xpi": xpi_of("1.0.2.11") } }, { now: NOW });
  const result = await fetch_signed(amo.options(dir, { builds: [build("1.0.2.11", 4711)] }));
  assert.equal(result.published?.run_id, 4711);
});

test("a waiting upload that AMO does not list alarms, so a failed upload cannot hold the nightly in silence", async (t) => {
  const dir = make_tmp_dir("desertfox-amo-signed-", t);
  const amo = fake_amo({ versions: () => [amo_version("1.0.2.11", "unreviewed")], files: {} }, { now: NOW });
  const result = await fetch_signed(amo.options(dir, { pending: [build("1.0.2.11"), build("1.0.2.12")] }));
  assert.deepEqual(result.alarms, [
    "1.0.2.12 counts as waiting, but AMO has no such version, so its upload failed. Delete the build-1.0.2.12 artifact or publish a newer beta with `just beta`.",
  ]);
});

test("a dry run reads AMO and downloads nothing", async (t) => {
  const dir = make_tmp_dir("desertfox-amo-signed-", t);
  const amo = fake_amo({ versions: () => [amo_version("1.0.2.11", "public")], files: { "desertfox-1.0.2.11.xpi": xpi_of("1.0.2.11") } }, { now: NOW });
  const result = await fetch_signed(amo.options(dir, { dry_run: true }));
  assert.equal(result.published, undefined);
  assert.equal(amo.requests.length, 1);
});

type StubRequest = { url: string; authorization: string | undefined };

// A real HTTP stub on 127.0.0.1, reached through AMO_API_BASE, for the command end to end.
async function start_stub(t: { after: (fn: () => void) => void }, versions: (base: string) => object[], files: Record<string, Buffer>) {
  const requests: StubRequest[] = [];
  const server = createServer((request: IncomingMessage, response) => {
    requests.push({ url: request.url ?? "", authorization: request.headers.authorization });
    if (!request.headers.authorization?.startsWith("JWT ")) {
      response.writeHead(401).end();
      return;
    }
    const path = new URL(request.url ?? "", "http://stub").pathname;
    if (path === "/api/v5/addons/addon/desertfox@uhs-robert/versions/") {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ results: versions(base) }));
      return;
    }
    const file = files[path.split("/").pop()!];
    if (file) response.writeHead(200).end(file);
    else response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, requests };
}

function run_script(args: string[], env: Record<string, string>): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--no-warnings", script, ...args], { env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("end to end against a local AMO stub: saves the approved xpi, writes the outputs and the summary, then exits red on a rejection", async (t) => {
  const dir = make_tmp_dir("desertfox-amo-signed-", t);
  const files = { "desertfox-1.0.2.11.xpi": xpi_of("1.0.2.11") };
  const stub = await start_stub(t, (base) => [amo_version("1.0.2.12", "disabled"), amo_version("1.0.2.11", "public", { url: `${base}/files/desertfox-1.0.2.11.xpi` })], files);
  const output = join(dir, "output");
  const summary = join(dir, "summary");
  const out_dir = join(dir, "web-ext-artifacts");
  const env = { WEB_EXT_API_KEY: "user:1:2", WEB_EXT_API_SECRET: "secret", AMO_API_BASE: `${stub.base}/api/v5/`, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary };
  const args = ["--channel-version", "1.0.2.10", "--builds", "[]", "--this-run-build", "1.0.2.11", "--run-id", "77", "--head-sha", SHA, "--out-dir", out_dir];
  const result = await run_script(args, env);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /::error::1\.0\.2\.12 was rejected or disabled at AMO\./);
  assert.equal(readFileSync(output, "utf8"), `version=1.0.2.11\nsource_run_id=77\nsource_sha=${SHA}\n`);
  assert.deepEqual(readFileSync(join(out_dir, "desertfox-1.0.2.11.xpi")), files["desertfox-1.0.2.11.xpi"]);
  assert.match(readFileSync(summary, "utf8"), /\| 1\.0\.2\.12 \| disabled \| rejected or disabled \|\n\| 1\.0\.2\.11 \| public \| approved, publishing from run 77 \|/);
  assert.ok(stub.requests.some((request) => request.url === "/api/v5/addons/addon/desertfox@uhs-robert/versions/?filter=all_with_unlisted"));
  assert.ok(stub.requests.some((request) => request.url === "/files/desertfox-1.0.2.11.xpi" && request.authorization?.startsWith("JWT ")));
});

test("end to end: a check run reports the same rejection as a warning, still publishes, and refuses an unknown alarm level", async (t) => {
  const dir = make_tmp_dir("desertfox-amo-signed-", t);
  const stub = await start_stub(t, (base) => [amo_version("1.0.2.12", "disabled"), amo_version("1.0.2.11", "public", { url: `${base}/files/desertfox-1.0.2.11.xpi` })], { "desertfox-1.0.2.11.xpi": xpi_of("1.0.2.11") });
  const output = join(dir, "output");
  const env = { WEB_EXT_API_KEY: "user:1:2", WEB_EXT_API_SECRET: "secret", AMO_API_BASE: `${stub.base}/api/v5/`, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(dir, "summary") };
  const args = ["--channel-version", "1.0.2.10", "--builds", JSON.stringify([build("1.0.2.11")]), "--out-dir", join(dir, "web-ext-artifacts")];
  const check = await run_script([...args, "--alarm-level", "warning"], env);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stderr, /::warning::1\.0\.2\.12 was rejected or disabled at AMO\./);
  assert.match(readFileSync(output, "utf8"), /^version=1\.0\.2\.11\n/);
  const requests_before = stub.requests.length;
  const typo = await run_script([...args, "--alarm-level", "warn"], env);
  assert.equal(typo.status, 1);
  assert.match(typo.stderr, /--alarm-level is 'warn'/);
  assert.equal(stub.requests.length, requests_before);
});

test("end to end: a dry run writes no outputs and no file, and a missing key stops before any request", async (t) => {
  const dir = make_tmp_dir("desertfox-amo-signed-", t);
  const stub = await start_stub(t, (base) => [amo_version("1.0.2.11", "public", { url: `${base}/files/desertfox-1.0.2.11.xpi` })], { "desertfox-1.0.2.11.xpi": xpi_of("1.0.2.11") });
  const output = join(dir, "output");
  const out_dir = join(dir, "web-ext-artifacts");
  const env = { WEB_EXT_API_KEY: "user:1:2", WEB_EXT_API_SECRET: "secret", AMO_API_BASE: `${stub.base}/api/v5/`, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(dir, "summary"), AMO_DRY_RUN: "1" };
  const args = ["--channel-version", "1.0.2.10", "--builds", JSON.stringify([build("1.0.2.11")]), "--out-dir", out_dir];
  const dry = await run_script(args, env);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /dry run: would download 1\.0\.2\.11/);
  assert.equal(existsSync(output), false);
  assert.equal(existsSync(out_dir), false);
  const keyless = await run_script(args, { ...env, WEB_EXT_API_SECRET: "" });
  assert.equal(keyless.status, 1);
  assert.match(keyless.stderr, /needs WEB_EXT_API_KEY/);
  assert.equal(stub.requests.length, 1);
});
