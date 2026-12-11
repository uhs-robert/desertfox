// Brings the AMO listing in line with the repo: the privacy policy (docs/privacy.md) and the previews (amo/previews.json). `just release`, `just sign_listed` and `just amo_listing` run it with the owner's AMO key.
// Usage: node tools/amo_listing.ts [--privacy docs/privacy.md] [--previews amo/previews.json]
// Env: WEB_EXT_API_KEY and WEB_EXT_API_SECRET (the AMO JWT issuer and secret), AMO_API_BASE (a local stub in tests).
// Each step reads the live listing first and writes only when it differs, so a rerun after any failure converges. A failed step is named on stderr and the exit code is 1, after the other step has run.
// The key, the secret and every token stay out of the output: an error carries the step, the request and the status, never a response body.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ADDON_GUID, AMO_API_BASE, amo_jwt } from "./amo_signed.ts";
import { option_reader } from "./beta_plan.ts";

const LOCALE = "en-US";
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export type WantedPreview = { caption: string; image: Buffer; size: [number, number]; file_name: string };
type LivePreview = { id: number; caption: string; position: number; size: [number, number] | undefined };

export class StepFailure extends Error {
  step: string;
  constructor(step: string, message: string) {
    super(message);
    this.step = step;
  }
}

export type ListingOptions = {
  api_base: string;
  key: string;
  secret: string;
  privacy_text: string;
  previews: WantedPreview[];
  fetch: typeof globalThis.fetch;
  now: () => number;
  log: (line: string) => void;
};

// PNG header: 8 signature bytes, then the IHDR chunk with width and height at bytes 16 and 20.
export function png_size(bytes: Buffer): [number, number] {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(signature)) throw new Error("not a PNG file");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

export function read_wanted_previews(list_path: string, root: string): WantedPreview[] {
  const rows = JSON.parse(readFileSync(list_path, "utf8")) as unknown;
  if (!Array.isArray(rows) || rows.length === 0) throw new Error(`${list_path} is not a non-empty JSON array`);
  return rows.map((row) => {
    const { file, caption } = row as { file?: unknown; caption?: unknown };
    if (typeof file !== "string" || typeof caption !== "string" || caption === "") throw new Error(`${list_path} holds a bad entry: ${JSON.stringify(row)}`);
    const image = readFileSync(join(root, file));
    return { caption, image, size: png_size(image), file_name: file.split("/").pop() ?? file };
  });
}

// One request per call and one token per request: AMO refuses a token older than 5 minutes, and a run with a slow upload can pass that.
function make_request(options: ListingOptions, step: string) {
  return async (method: string, path: string, body?: { json?: unknown; form?: FormData }): Promise<unknown> => {
    const headers: Record<string, string> = { Authorization: `JWT ${amo_jwt(options.key, options.secret, options.now())}` };
    let payload: string | FormData | null = body?.form ?? null;
    if (body?.json !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body.json);
    }
    let response: Response;
    try {
      response = await options.fetch(new URL(path, options.api_base), { method, headers, body: payload });
    } catch {
      throw new StepFailure(step, `${method} ${path.split("?")[0]} did not reach AMO`);
    }
    if (!response.ok) throw new StepFailure(step, `AMO answered ${response.status} to ${method} ${path.split("?")[0]}`);
    const text = await response.text();
    return text === "" ? undefined : (JSON.parse(text) as unknown);
  };
}

const addon_path = (suffix: string) => `addons/addon/${encodeURIComponent(ADDON_GUID)}/${suffix}`;

export async function sync_privacy_policy(options: ListingOptions): Promise<"unchanged" | "replaced"> {
  const step = "privacy policy";
  const request = make_request(options, step);
  const live = (await request("GET", addon_path("eula_policy/?show_source=true"))) as { privacy_policy?: Record<string, unknown> | null } | undefined;
  const live_text = live?.privacy_policy?.[LOCALE];
  // The source AMO returns may lose a final newline, which is not a difference worth a write.
  if (typeof live_text === "string" && live_text.trimEnd() === options.privacy_text.trimEnd()) {
    options.log("privacy policy: the listing already has this text.");
    return "unchanged";
  }
  await request("PATCH", addon_path("eula_policy/"), { json: { privacy_policy: { [LOCALE]: options.privacy_text } } });
  options.log("privacy policy: replaced.");
  return "replaced";
}

function parse_live_previews(body: unknown): LivePreview[] {
  const rows = (body as { previews?: unknown })?.previews;
  if (!Array.isArray(rows)) throw new StepFailure("previews", "the add-on detail has no previews array");
  return rows
    .map((row) => {
      const { id, caption, position, image_size } = row as { id?: unknown; caption?: Record<string, unknown> | null; position?: unknown; image_size?: unknown };
      if (typeof id !== "number") throw new StepFailure("previews", "a live preview has no numeric id");
      const size = Array.isArray(image_size) && typeof image_size[0] === "number" && typeof image_size[1] === "number" ? ([image_size[0], image_size[1]] as [number, number]) : undefined;
      return { id, caption: typeof caption?.[LOCALE] === "string" ? caption[LOCALE] : "", position: typeof position === "number" ? position : 0, size };
    })
    .sort((a, b) => a.position - b.position || a.id - b.id);
}

export function previews_match(live: LivePreview[], wanted: WantedPreview[]): boolean {
  return live.length === wanted.length && live.every((preview, index) => preview.caption === wanted[index]!.caption && preview.size?.[0] === wanted[index]!.size[0] && preview.size?.[1] === wanted[index]!.size[1]);
}

// Order matters for safety: every new preview is uploaded and captioned before the first delete, and the deletes name only the ids read before the first upload. A failure before the deletes leaves every old preview live, and a rerun reads the then-live set (old and new together) and replaces it again, so it ends with exactly the wanted set and never with none.
export async function sync_previews(options: ListingOptions): Promise<"unchanged" | "replaced"> {
  const step = "previews";
  const request = make_request(options, step);
  const live = parse_live_previews(await request("GET", addon_path("")));
  if (previews_match(live, options.previews)) {
    options.log(`previews: the listing already shows these ${live.length}.`);
    return "unchanged";
  }
  const old_ids = live.map((preview) => preview.id);
  const new_ids: number[] = [];
  for (const [position, wanted] of options.previews.entries()) {
    const form = new FormData();
    form.set("image", new Blob([new Uint8Array(wanted.image)], { type: "image/png" }), wanted.file_name);
    form.set("position", String(position));
    const created = (await request("POST", addon_path("previews/"), { form })) as { id?: unknown } | undefined;
    if (typeof created?.id !== "number") throw new StepFailure(step, `AMO gave no id for the uploaded ${wanted.file_name}`);
    new_ids.push(created.id);
    await request("PATCH", addon_path(`previews/${created.id}/`), { json: { caption: { [LOCALE]: wanted.caption }, position } });
  }
  for (const id of old_ids) await request("DELETE", addon_path(`previews/${id}/`));
  options.log(`previews: uploaded ${new_ids.length}, removed ${old_ids.length}.`);
  return "replaced";
}

export type StepResult = { step: string; failure: string | undefined };

export async function run_listing(options: ListingOptions): Promise<StepResult[]> {
  const results: StepResult[] = [];
  for (const [step, run] of [["privacy policy", sync_privacy_policy], ["previews", sync_previews]] as const) {
    try {
      await run(options);
      results.push({ step, failure: undefined });
    } catch (error) {
      results.push({ step, failure: error instanceof StepFailure ? error.message : `${step} failed unexpectedly` });
    }
  }
  return results;
}

async function main(argv: string[]) {
  const option = option_reader(argv, "amo_listing");
  const key = process.env.WEB_EXT_API_KEY ?? "";
  const secret = process.env.WEB_EXT_API_SECRET ?? "";
  if (key === "" || secret === "") throw new Error("amo_listing needs WEB_EXT_API_KEY and WEB_EXT_API_SECRET (the AMO JWT issuer and secret) in the environment.");
  const results = await run_listing({
    api_base: process.env.AMO_API_BASE || AMO_API_BASE,
    key,
    secret,
    privacy_text: readFileSync(resolve(REPO_ROOT, option("privacy", "docs/privacy.md")), "utf8"),
    previews: read_wanted_previews(resolve(REPO_ROOT, option("previews", "amo/previews.json")), REPO_ROOT),
    fetch: globalThis.fetch,
    now: Date.now,
    log: (line) => console.log(line),
  });
  const failed = results.filter((result) => result.failure !== undefined);
  for (const { step, failure } of failed) console.error(`amo_listing: step "${step}" failed: ${failure}`);
  if (failed.length > 0) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
