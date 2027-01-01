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
  // Read inside the step that needs them, so an unreadable input fails that step alone.
  load_privacy_text: () => string;
  load_previews: () => WantedPreview[];
  fetch: typeof globalThis.fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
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

function load_input<T>(step: string, what: string, load: () => T): T {
  try {
    return load();
  } catch (error) {
    throw new StepFailure(step, `could not read ${what}: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

// AMO resizes a preview in a background task: the upload answers at once, and image_size stays empty until the task ran.
const CONFIRM_ATTEMPTS = 5;
const CONFIRM_DELAY_MS = 2000;

const addon_path = (suffix: string) => `addons/addon/${encodeURIComponent(ADDON_GUID)}/${suffix}`;

export async function sync_privacy_policy(options: ListingOptions): Promise<"unchanged" | "replaced"> {
  const step = "privacy policy";
  const privacy_text = load_input(step, "docs/privacy.md", options.load_privacy_text);
  const request = make_request(options, step);
  const live = (await request("GET", addon_path("eula_policy/?show_source=true"))) as { privacy_policy?: Record<string, unknown> | null } | undefined;
  const live_text = live?.privacy_policy?.[LOCALE];
  // The source AMO returns may lose a final newline, which is not a difference worth a write.
  if (typeof live_text === "string" && live_text.trimEnd() === privacy_text.trimEnd()) {
    options.log("privacy policy: the listing already has this text.");
    return "unchanged";
  }
  await request("PATCH", addon_path("eula_policy/"), { json: { privacy_policy: { [LOCALE]: privacy_text } } });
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

const same_size = (live: LivePreview, wanted: WantedPreview) => live.size?.[0] === wanted.size[0] && live.size?.[1] === wanted.size[1];

export function previews_match(live: LivePreview[], wanted: WantedPreview[]): boolean {
  return live.length === wanted.length && live.every((preview, index) => preview.caption === wanted[index]!.caption && same_size(preview, wanted[index]!));
}

// Only a missing caption is repaired in place. Other text means previews.json was edited, maybe along with a picture of the same size, which sizes cannot show.
function only_captions_missing(live: LivePreview[], wanted: WantedPreview[]): boolean {
  return live.length === wanted.length && live.every((preview, index) => (preview.caption === "" || preview.caption === wanted[index]!.caption) && same_size(preview, wanted[index]!));
}

async function read_live_previews(request: ReturnType<typeof make_request>): Promise<LivePreview[]> {
  return parse_live_previews(await request("GET", addon_path("")));
}

// Waits until every new id is listed with the full-size image the file has, which proves the background resize ran. Returns what is still wrong after the last try, one line per id.
async function unready_previews(options: ListingOptions, request: ReturnType<typeof make_request>, new_ids: number[], wanted: WantedPreview[]): Promise<string[]> {
  let problems: string[] = [];
  for (let attempt = 1; attempt <= CONFIRM_ATTEMPTS; attempt++) {
    const live = await read_live_previews(request);
    problems = new_ids.flatMap((id, index) => {
      const have = live.find((preview) => preview.id === id);
      if (have !== undefined && same_size(have, wanted[index]!)) return [];
      const size = have?.size;
      const expected = wanted[index]!.size;
      return [`id ${id} expected ${expected.join("x")}, AMO reported ${have === undefined ? "no such preview" : size === undefined ? "no size" : size.join("x")}`];
    });
    if (problems.length === 0) return [];
    if (attempt < CONFIRM_ATTEMPTS) await options.sleep(CONFIRM_DELAY_MS);
  }
  return problems;
}

type CaptionTarget = { id: number; caption: string; position: number };

// Sends each caption and reads the listing back, resending what did not stick. Only for previews whose image size AMO already reports: its resize task saves the whole preview, which drops a caption sent while it runs. Returns what is still wrong after the last try, one line per id.
async function unsettled_captions(options: ListingOptions, request: ReturnType<typeof make_request>, targets: CaptionTarget[]): Promise<string[]> {
  let pending = targets;
  let problems: string[] = [];
  for (let attempt = 1; attempt <= CONFIRM_ATTEMPTS; attempt++) {
    for (const { id, caption, position } of pending) await request("PATCH", addon_path(`previews/${id}/`), { json: { caption: { [LOCALE]: caption }, position } });
    const live = await read_live_previews(request);
    problems = [];
    // Every target is checked again, not only the resent ones, because a later read can show an earlier caption gone.
    pending = targets.filter(({ id, caption, position }) => {
      const have = live.find((preview) => preview.id === id);
      if (have?.caption === caption && have.position === position) return false;
      problems.push(have === undefined ? `id ${id} is not listed` : `id ${id} has ${have.caption === "" ? "no caption" : have.caption === caption ? "its caption" : "another caption"} at position ${have.position}, expected position ${position}`);
      return true;
    });
    if (pending.length === 0) return [];
    if (attempt < CONFIRM_ATTEMPTS) await options.sleep(CONFIRM_DELAY_MS);
  }
  return problems;
}

const captions_not_kept = (problems: string[]) => `the previews did not keep their captions and order (${problems.join("; ")})`;

async function repair_captions(options: ListingOptions, request: ReturnType<typeof make_request>, live: LivePreview[], wanted: WantedPreview[]): Promise<void> {
  const targets = live.flatMap((preview, index) => (preview.caption === wanted[index]!.caption ? [] : [{ id: preview.id, caption: wanted[index]!.caption, position: preview.position }]));
  const problems = await unsettled_captions(options, request, targets);
  if (problems.length > 0) throw new StepFailure("previews", `${captions_not_kept(problems)}; nothing was uploaded or removed`);
  options.log(`previews: set ${targets.length} missing captions and confirmed them, uploaded nothing. The pictures were not compared, only their sizes. If a picture file changed since its upload, delete the previews on the AMO developer hub and run again.`);
}

// Order matters for safety. Every new preview is uploaded, resized, captioned and confirmed before the first delete, and the deletes name only the ids read before the first upload. A failure before the deletes removes what this run uploaded, so the old previews stay as they were. A rerun reads the live set and converges from there.
export async function sync_previews(options: ListingOptions): Promise<"unchanged" | "repaired" | "replaced"> {
  const step = "previews";
  const wanted = load_input(step, "amo/previews.json and its images", options.load_previews);
  const request = make_request(options, step);
  const live = await read_live_previews(request);
  if (previews_match(live, wanted)) {
    options.log(`previews: the listing already has these ${live.length} captions and sizes. The pictures were not compared.`);
    return "unchanged";
  }
  if (only_captions_missing(live, wanted)) {
    await repair_captions(options, request, live, wanted);
    return "repaired";
  }
  const old_ids = live.map((preview) => preview.id);
  const new_ids: number[] = [];
  try {
    for (const [position, preview] of wanted.entries()) {
      const form = new FormData();
      form.set("image", new Blob([new Uint8Array(preview.image)], { type: "image/png" }), preview.file_name);
      form.set("position", String(position));
      const created = (await request("POST", addon_path("previews/"), { form })) as { id?: unknown } | undefined;
      if (typeof created?.id !== "number") throw new StepFailure(step, `AMO gave no id for the uploaded ${preview.file_name}`);
      new_ids.push(created.id);
    }
    const unready = await unready_previews(options, request, new_ids, wanted);
    if (unready.length > 0) throw new StepFailure(step, `the new previews did not show their image sizes in time (${unready.join("; ")})`);
    const unsettled = await unsettled_captions(options, request, new_ids.map((id, position) => ({ id, caption: wanted[position]!.caption, position })));
    if (unsettled.length > 0) throw new StepFailure(step, captions_not_kept(unsettled));
  } catch (error) {
    const problem = error instanceof StepFailure ? error.message : "the replace failed unexpectedly";
    const stuck: number[] = [];
    for (const id of new_ids) {
      try {
        await request("DELETE", addon_path(`previews/${id}/`));
      } catch {
        stuck.push(id);
      }
    }
    const rollback = stuck.length === 0 ? "the new previews were removed again" : `rollback failed for preview ids ${stuck.join(", ")}`;
    throw new StepFailure(step, `${problem}; ${rollback}`);
  }
  for (const id of old_ids) await request("DELETE", addon_path(`previews/${id}/`));
  options.log(`previews: uploaded ${new_ids.length} with their captions confirmed, removed ${old_ids.length}.`);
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
    load_privacy_text: () => readFileSync(resolve(REPO_ROOT, option("privacy", "docs/privacy.md")), "utf8"),
    load_previews: () => read_wanted_previews(resolve(REPO_ROOT, option("previews", "amo/previews.json")), REPO_ROOT),
    fetch: globalThis.fetch,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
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
