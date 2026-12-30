import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { crc32 } from "node:zlib";
import { ADDON_GUID } from "../../tools/amo_signed.ts";
import { versions_to_attach } from "../../tools/attach_listed.ts";
import { make_tmp_dir } from "../support/tmp_dir.ts";

const script = new URL("../../tools/attach_listed.ts", import.meta.url).pathname;
const VERSIONS_PATH = `/api/v5/addons/addon/${encodeURIComponent(ADDON_GUID)}/versions/`;

function make_xpi(manifest: Record<string, unknown>): Buffer {
  const raw = Buffer.from(JSON.stringify(manifest));
  const name = Buffer.from("manifest.json");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc32(raw), 14);
  local.writeUInt32LE(raw.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc32(raw), 16);
  central.writeUInt32LE(raw.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(name.length, 28);
  const directory = Buffer.concat([central, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(30 + name.length + raw.length, 16);
  return Buffer.concat([local, name, raw, directory, end]);
}

const good_manifest = (version: string) => ({ version, browser_specific_settings: { gecko: { id: ADDON_GUID } } });
const sha256 = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

type AmoEntry = { status: number; file_status?: string; xpi?: Buffer; hash?: string };

// A stand-in for the AMO version detail and the file download, plus a fake gh whose state is a JSON file: `api` lists the releases and `release upload` adds the asset and refuses one that exists (what gh does without --clobber).
async function make_world(t: TestContext, releases: { tag_name: string; prerelease?: boolean; draft?: boolean; assets?: string[] }[], amo: Record<string, AmoEntry>) {
  const dir = make_tmp_dir("attach-listed-test-", t);
  const state_path = join(dir, "gh_state.json");
  const calls_path = join(dir, "gh_calls.log");
  writeFileSync(state_path, JSON.stringify(releases.map((row) => ({ prerelease: false, draft: false, assets: [], ...row }))));
  writeFileSync(calls_path, "");
  const gh_path = join(dir, "gh");
  writeFileSync(
    gh_path,
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls_path)}, args.join(" ") + "\\n");
const state = JSON.parse(fs.readFileSync(${JSON.stringify(state_path)}, "utf8"));
if (args[0] === "api") {
  for (const row of state) console.log(JSON.stringify(row));
} else if (args[0] === "release" && args[1] === "upload") {
  const name = args[3].split("/").pop();
  const release = state.find((row) => row.tag_name === args[2]);
  if (!release || release.assets.includes(name)) { console.error("asset exists or no release"); process.exit(1); }
  release.assets.push(name);
  fs.writeFileSync(${JSON.stringify(state_path)}, JSON.stringify(state));
  fs.writeFileSync(${JSON.stringify(join(dir, "uploaded_"))} + name, fs.readFileSync(args[3]));
} else process.exit(2);
`,
  );
  chmodSync(gh_path, 0o755);
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://stub").pathname;
    requests.push(path);
    assert.equal(request.headers.authorization, undefined, "AMO is read anonymously");
    const download = /^\/files\/(.+)\.xpi$/.exec(path);
    if (download) {
      response.writeHead(200);
      return response.end(amo[download[1]!]!.xpi);
    }
    const version = path.startsWith(VERSIONS_PATH) ? path.slice(VERSIONS_PATH.length).replace(/\/$/, "") : "";
    const entry = amo[version];
    if (!entry) {
      response.writeHead(404);
      return response.end("{}");
    }
    response.writeHead(entry.status, { "Content-Type": "application/json" });
    const { port } = server.address() as AddressInfo;
    response.end(JSON.stringify({ version, file: { status: entry.file_status ?? "public", url: `http://127.0.0.1:${port}/files/${version}.xpi`, hash: entry.hash ?? (entry.xpi ? sha256(entry.xpi) : "") } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => void server.close());
  const { port } = server.address() as AddressInfo;
  const run = () =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [script, "--repo", "owner/repo"], { env: { PATH: process.env.PATH ?? "", AMO_API_BASE: `http://127.0.0.1:${port}/api/v5/`, ATTACH_GH: gh_path } });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    });
  const uploads = () => readFileSync(calls_path, "utf8").split("\n").filter((line) => line.startsWith("release upload"));
  return { run, requests, uploads, uploaded: (name: string) => (existsSync(join(dir, `uploaded_${name}`)) ? readFileSync(join(dir, `uploaded_${name}`)) : undefined) };
}

test("a stable release without its xpi gets the approved one, and a second run does nothing", async (t) => {
  const xpi = make_xpi(good_manifest("1.0.4"));
  const world = await make_world(t, [{ tag_name: "v1.0.4", assets: ["desertfox-host"] }], { "1.0.4": { status: 200, xpi } });
  const first = await world.run();
  assert.equal(first.code, 0, first.stderr);
  assert.deepEqual(world.uploads(), [`release upload v1.0.4 ${world.uploads()[0]!.split(" ")[3]} --repo owner/repo`]);
  assert.ok(!world.uploads()[0]!.includes("--clobber"), "no --clobber");
  assert.deepEqual(world.uploaded("desertfox-1.0.4.xpi"), xpi);
  const requests_after_first = world.requests.length;
  const second = await world.run();
  assert.equal(second.code, 0, second.stderr);
  assert.equal(world.uploads().length, 1, "the asset name is the record, so nothing is uploaded again");
  assert.equal(world.requests.length, requests_after_first, "a finished release costs no AMO request");
});

test("a version still in review answers 404, so the run exits 0 and uploads nothing", async (t) => {
  const world = await make_world(t, [{ tag_name: "v1.0.4" }], {});
  const done = await world.run();
  assert.equal(done.code, 0, done.stderr);
  assert.match(done.stdout, /still in review/);
  assert.deepEqual(world.uploads(), []);
});

test("a file that AMO has not made public is not attached", async (t) => {
  const world = await make_world(t, [{ tag_name: "v1.0.4" }], { "1.0.4": { status: 200, file_status: "unreviewed", xpi: make_xpi(good_manifest("1.0.4")) } });
  const done = await world.run();
  assert.equal(done.code, 0, done.stderr);
  assert.deepEqual(world.uploads(), []);
});

test("a download that does not match the hash AMO gives fails the run and uploads nothing", async (t) => {
  const world = await make_world(t, [{ tag_name: "v1.0.4" }], { "1.0.4": { status: 200, xpi: make_xpi(good_manifest("1.0.4")), hash: sha256(Buffer.from("something else")) } });
  const done = await world.run();
  assert.equal(done.code, 1);
  assert.match(done.stderr, /does not match the hash/);
  assert.deepEqual(world.uploads(), []);
});

for (const [name, manifest, message] of [
  ["a wrong version", good_manifest("1.0.9"), /version 1\.0\.9, not 1\.0\.4/],
  ["a wrong id", { version: "1.0.4", browser_specific_settings: { gecko: { id: "other@example" } } }, /the id other@example/],
  ["an update_url", { version: "1.0.4", browser_specific_settings: { gecko: { id: ADDON_GUID, update_url: "https://example.invalid/updates.json" } } }, /update_url/],
] as const) {
  test(`a manifest with ${name} fails the run and uploads nothing`, async (t) => {
    const world = await make_world(t, [{ tag_name: "v1.0.4" }], { "1.0.4": { status: 200, xpi: make_xpi(manifest) } });
    const done = await world.run();
    assert.equal(done.code, 1);
    assert.match(done.stderr, message);
    assert.deepEqual(world.uploads(), []);
  });
}

test("one bad version fails the run but a good one still gets its xpi", async (t) => {
  const world = await make_world(t, [{ tag_name: "v1.0.5" }, { tag_name: "v1.0.4" }], { "1.0.5": { status: 200, xpi: make_xpi(good_manifest("1.0.5")), hash: "sha256:00" }, "1.0.4": { status: 200, xpi: make_xpi(good_manifest("1.0.4")) } });
  const done = await world.run();
  assert.equal(done.code, 1);
  assert.equal(world.uploads().length, 1);
  assert.ok(world.uploaded("desertfox-1.0.4.xpi"));
});

test("an AMO error other than 404 fails the run", async (t) => {
  const world = await make_world(t, [{ tag_name: "v1.0.4" }], { "1.0.4": { status: 500 } });
  const done = await world.run();
  assert.equal(done.code, 1);
  assert.match(done.stderr, /AMO answered 500/);
});

test("releases below 1.0.3, prereleases, drafts and betas are left alone", () => {
  const releases = [
    { tag_name: "v1.0.2", prerelease: false, draft: false, assets: [] },
    { tag_name: "v1.0.3", prerelease: false, draft: false, assets: [] },
    { tag_name: "v1.0.3.7", prerelease: true, draft: false, assets: [] },
    { tag_name: "v1.0.3.8", prerelease: false, draft: false, assets: [] },
    { tag_name: "v1.1.0", prerelease: true, draft: false, assets: [] },
    { tag_name: "v1.2.0", prerelease: false, draft: true, assets: [] },
    { tag_name: "beta-channel", prerelease: false, draft: false, assets: [] },
    { tag_name: "v1.0.4", prerelease: false, draft: false, assets: ["desertfox-1.0.4.xpi"] },
    { tag_name: "v1.0.5", prerelease: false, draft: false, assets: ["desertfox-host"] },
  ];
  assert.deepEqual(versions_to_attach(releases), ["1.0.3", "1.0.5"]);
});

test("a stable release after a middle-number bump is attached like any other", () => {
  const releases = [
    { tag_name: "v1.0.9", prerelease: false, draft: false, assets: ["desertfox-1.0.9.xpi"] },
    { tag_name: "v1.1.0", prerelease: false, draft: false, assets: [] },
  ];
  assert.deepEqual(versions_to_attach(releases), ["1.1.0"]);
});

test("v1.0.2 gets no AMO request and no upload", async (t) => {
  const world = await make_world(t, [{ tag_name: "v1.0.2" }], { "1.0.2": { status: 200, xpi: make_xpi(good_manifest("1.0.2")) } });
  const done = await world.run();
  assert.equal(done.code, 0, done.stderr);
  assert.deepEqual(world.requests, []);
  assert.deepEqual(world.uploads(), []);
});

test("the attach-listed workflow is hardened like the beta workflow", () => {
  const text = readFileSync(new URL("../../.github/workflows/attach-listed.yml", import.meta.url), "utf8")
    .replace(/^\s*#.*$/gm, "")
    .replace(/ #.*$/gm, "");
  assert.match(text, /^permissions: \{\}$/m);
  assert.equal(text.match(/contents: write/g)?.length, 1);
  assert.match(text, /^concurrency:\n  group: attach-listed-\$\{\{ github\.ref \}\}\n  cancel-in-progress: false$/m);
  assert.match(text, /github\.ref == 'refs\/heads\/main'/);
  assert.ok(!/^on:\n(?:.*\n)*?\s+pull_request/m.test(text), "no pull request trigger");
  for (const use of text.matchAll(/uses: (\S+)/g)) assert.match(use[1]!, /@[0-9a-f]{40}$/, "an action is pinned by its commit SHA");
  assert.equal(text.match(/GH_TOKEN/g)?.length, 1, "set on one step only");
  assert.ok(!/secrets\./.test(text), "no secret but the GitHub token");
  assert.ok(!/--clobber/.test(text));
});
