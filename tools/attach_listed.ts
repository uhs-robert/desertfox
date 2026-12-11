// Adds the xpi that AMO approved to the GitHub release of a stable version. The attach-listed workflow runs it every night with no AMO key: it reads AMO anonymously.
// Usage: node tools/attach_listed.ts [--repo owner/name]   (the repo defaults to $GITHUB_REPOSITORY)
// Env: AMO_API_BASE (a local stub in tests), GH_TOKEN (read by gh), ATTACH_GH (the gh program, a stub in tests).
// Exit 0 when nothing is left to do, including a version that AMO still reviews. Exit 1 when a download fails its hash or manifest check or a call fails, and the xpi of that version is not uploaded.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ADDON_GUID, AMO_API_BASE, hash_matches } from "./amo_signed.ts";
import { option_reader } from "./beta_plan.ts";
import { compare_release_versions, parse_release_version } from "../src/shared/host_version.ts";

// 1.0.2 has no listed xpi on its release and stays that way.
export const FIRST_ATTACHED_VERSION = "1.0.3";

export type ReleaseRow = { tag_name: string; prerelease: boolean; draft: boolean; assets: string[] };

export type AttachOptions = {
  api_base: string;
  releases: ReleaseRow[];
  fetch: typeof globalThis.fetch;
  // Uploads the file to the release of the tag. Never replaces an asset.
  upload: (tag: string, path: string) => void;
  // Throws when the xpi's manifest is not the add-on of this version without an update_url.
  check_manifest: (path: string, version: string) => void;
  work_dir: string;
  log: (line: string) => void;
};

export const xpi_name = (version: string) => `desertfox-${version}.xpi`;

// Non-prerelease, non-draft releases tagged v<x.y.z> from FIRST_ATTACHED_VERSION up, whose assets lack the xpi. The asset name is the record of what is done.
export function versions_to_attach(releases: ReleaseRow[]): string[] {
  const first = parse_release_version(FIRST_ATTACHED_VERSION)!;
  return releases.flatMap((release) => {
    const version = release.tag_name.startsWith("v") ? release.tag_name.slice(1) : "";
    const parsed = parse_release_version(version);
    if (release.prerelease || release.draft || parsed === undefined || parsed.beta !== undefined) return [];
    if (compare_release_versions(parsed, first) < 0 || release.assets.includes(xpi_name(version))) return [];
    return [version];
  });
}

export type AttachResult = { attached: string[]; waiting: string[]; errors: string[] };

export async function attach_listed(options: AttachOptions): Promise<AttachResult> {
  const result: AttachResult = { attached: [], waiting: [], errors: [] };
  for (const version of versions_to_attach(options.releases)) {
    try {
      const detail_response = await options.fetch(new URL(`addons/addon/${encodeURIComponent(ADDON_GUID)}/versions/${version}/`, options.api_base));
      if (detail_response.status === 404) {
        options.log(`${version}: AMO does not list it yet, so it is still in review. Nothing to attach.`);
        result.waiting.push(version);
        continue;
      }
      if (!detail_response.ok) throw new Error(`AMO answered ${detail_response.status} to the version detail`);
      const { file } = (await detail_response.json()) as { file?: { status?: unknown; url?: unknown; hash?: unknown } };
      if (file?.status !== "public") {
        options.log(`${version}: the file status at AMO is '${String(file?.status)}', not public. Nothing to attach.`);
        result.waiting.push(version);
        continue;
      }
      if (typeof file.url !== "string" || typeof file.hash !== "string") throw new Error("AMO gave no file url or hash");
      const download = await options.fetch(new URL(file.url));
      if (!download.ok) throw new Error(`AMO answered ${download.status} to the download`);
      const bytes = Buffer.from(await download.arrayBuffer());
      if (!hash_matches(bytes, file.hash)) throw new Error("the downloaded xpi does not match the hash AMO gives");
      const path = join(options.work_dir, xpi_name(version));
      writeFileSync(path, bytes);
      options.check_manifest(path, version);
      options.upload(`v${version}`, path);
      options.log(`${version}: attached ${xpi_name(version)}.`);
      result.attached.push(version);
    } catch (error) {
      result.errors.push(`${version}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}

// unzip reads the manifest from the file, as the beta workflow's smoke check does.
export function check_listed_manifest(path: string, version: string): void {
  const unzip = spawnSync("unzip", ["-p", path, "manifest.json"], { encoding: "utf8" });
  if (unzip.status !== 0) throw new Error("the xpi has no readable manifest.json");
  const manifest = JSON.parse(unzip.stdout) as { version?: unknown; browser_specific_settings?: { gecko?: { id?: unknown; update_url?: unknown } }; applications?: { gecko?: { update_url?: unknown } } };
  const gecko = manifest.browser_specific_settings?.gecko;
  if (gecko?.id !== ADDON_GUID) throw new Error(`the xpi manifest has the id ${String(gecko?.id)}, not ${ADDON_GUID}`);
  if (manifest.version !== version) throw new Error(`the xpi manifest has the version ${String(manifest.version)}, not ${version}`);
  if (gecko.update_url !== undefined || manifest.applications?.gecko?.update_url !== undefined) throw new Error("the xpi manifest has an update_url, so it is a self-hosted build and not the AMO file");
}

function gh_program(): string {
  return process.env.ATTACH_GH || "gh";
}

function read_releases(repo: string): ReleaseRow[] {
  const listed = spawnSync(gh_program(), ["api", "--paginate", `repos/${repo}/releases`, "--jq", ".[] | {tag_name, prerelease, draft, assets: [.assets[].name]}"], { encoding: "utf8" });
  if (listed.status !== 0) throw new Error(`gh could not list the releases of ${repo}`);
  return listed.stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as ReleaseRow);
}

async function main(argv: string[]) {
  const option = option_reader(argv, "attach_listed");
  const repo = option("repo", process.env.GITHUB_REPOSITORY ?? "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("attach_listed needs --repo owner/name or GITHUB_REPOSITORY.");
  const work_dir = mkdtempSync(join(tmpdir(), "attach-listed-"));
  try {
    const result = await attach_listed({
      api_base: process.env.AMO_API_BASE || AMO_API_BASE,
      releases: read_releases(repo),
      fetch: globalThis.fetch,
      // No --clobber: an asset that appeared since the list was read makes the upload fail instead of being replaced.
      upload: (tag, path) => {
        const uploaded = spawnSync(gh_program(), ["release", "upload", tag, path, "--repo", repo], { encoding: "utf8" });
        if (uploaded.status !== 0) throw new Error(`gh release upload failed: ${uploaded.stderr.trim()}`);
      },
      check_manifest: check_listed_manifest,
      work_dir,
      log: (line) => console.log(line),
    });
    if (result.attached.length === 0 && result.waiting.length === 0 && result.errors.length === 0) console.log("Every stable release from 1.0.3 up already has its xpi.");
    for (const error of result.errors) console.error(`::error::${error}`);
    if (result.errors.length > 0) process.exitCode = 1;
  } finally {
    rmSync(work_dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
