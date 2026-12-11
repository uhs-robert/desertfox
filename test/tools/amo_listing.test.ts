import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { ADDON_GUID } from "../../tools/amo_signed.ts";
import { png_size, read_wanted_previews, run_listing, sync_previews, sync_privacy_policy, type ListingOptions, type WantedPreview } from "../../tools/amo_listing.ts";

const script = new URL("../../tools/amo_listing.ts", import.meta.url).pathname;
const repo_root = new URL("../../", import.meta.url).pathname;
const KEY = "user:1234:56";
const SECRET = "the-secret-that-must-not-leak";
const GUID_PATH = `/api/v5/addons/addon/${encodeURIComponent(ADDON_GUID)}`;

function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.write("IHDR", 12);
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

const wanted = (names: string[]): WantedPreview[] => names.map((name) => ({ caption: `caption ${name}`, image: png(1280, 800), size: [1280, 800], file_name: `${name}.png` }));
const live_row = (id: number, name: string, position: number, size: [number, number] = [1280, 800]) => ({ id, caption: { "en-US": `caption ${name}` }, position, image_size: size });

type Seen = { method: string; path: string; body: string; token: Record<string, unknown> };
type Stub = { base: string; seen: Seen[]; previews: ReturnType<typeof live_row>[]; policy: { text: string | null }; fail_on: (method: string, pattern: RegExp, status?: number) => void; clear_failures: () => void; close: () => Promise<void> };

function read_body(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("latin1")));
  });
}

// A stand-in for the AMO add-on API with real state: uploads add a preview, deletes remove it, so the end state of a run can be read.
async function start_stub(previews: ReturnType<typeof live_row>[], policy: string | null, resize_gets = 0): Promise<Stub> {
  const seen: Seen[] = [];
  const failures: { method: string; pattern: RegExp; status: number }[] = [];
  const state = { previews: [...previews], policy: { text: policy }, next_id: 900 };
  // A new preview shows an empty image_size for this many reads of the add-on detail, as AMO does until its resize task ran.
  const hidden = new Map<number, number>();
  const server = createServer(async (request, response) => {
    const body = await read_body(request);
    const url = new URL(request.url ?? "/", "http://stub");
    const method = request.method ?? "GET";
    const auth = request.headers.authorization ?? "";
    const token = auth.startsWith("JWT ") ? (JSON.parse(Buffer.from(auth.slice(4).split(".")[1]!, "base64url").toString()) as Record<string, unknown>) : {};
    seen.push({ method, path: url.pathname + url.search, body, token });
    const send = (status: number, json?: unknown) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      // An error body that echoes the credentials checks that the tool never prints a response body.
      response.end(status >= 400 ? JSON.stringify({ detail: `bad request from ${auth}`, key: KEY, secret: SECRET }) : json === undefined ? "" : JSON.stringify(json));
    };
    const failure = failures.find((entry) => entry.method === method && entry.pattern.test(url.pathname));
    if (failure) return send(failure.status);
    if (!url.pathname.startsWith(GUID_PATH)) return send(404);
    const rest = url.pathname.slice(GUID_PATH.length);
    if (method === "GET" && rest === "/") {
      return send(200, {
        previews: state.previews.map((row) => {
          const left = hidden.get(row.id) ?? 0;
          if (left > 0) hidden.set(row.id, left - 1);
          return left > 0 ? { ...row, image_size: [] } : row;
        }),
      });
    }
    if (rest === "/eula_policy/" && method === "GET") return send(200, { privacy_policy: state.policy.text === null ? null : { "en-US": state.policy.text } });
    if (rest === "/eula_policy/" && method === "PATCH") {
      state.policy.text = (JSON.parse(body) as { privacy_policy: { "en-US": string } }).privacy_policy["en-US"];
      return send(200, {});
    }
    if (rest === "/previews/" && method === "POST") {
      const id = state.next_id++;
      assert.match(body, /name="image"; filename="[^"]+\.png"/);
      hidden.set(id, resize_gets);
      state.previews.push({ id, caption: { "en-US": "" }, position: Number(/name="position"\r\n\r\n(\d+)/.exec(body)?.[1] ?? "0"), image_size: [1280, 800] });
      return send(201, { id });
    }
    const one = /^\/previews\/(\d+)\/$/.exec(rest);
    const row = one ? state.previews.find((entry) => entry.id === Number(one[1])) : undefined;
    if (one && method === "PATCH" && row) {
      const patch = JSON.parse(body) as { caption: { "en-US": string }; position: number };
      row.caption = patch.caption;
      row.position = patch.position;
      return send(200, {});
    }
    if (one && method === "DELETE" && row) {
      state.previews.splice(state.previews.indexOf(row), 1);
      return send(204);
    }
    return send(404);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}/api/v5/`,
    seen,
    get previews() {
      return state.previews;
    },
    policy: state.policy,
    fail_on: (method, pattern, status = 500) => void failures.push({ method, pattern, status }),
    clear_failures: () => void failures.splice(0, failures.length),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  } as Stub;
}

function options_for(stub: Stub, wanted_previews: WantedPreview[], overrides: Partial<ListingOptions> = {}): ListingOptions {
  return { api_base: stub.base, key: KEY, secret: SECRET, load_privacy_text: () => "the policy\n", load_previews: () => wanted_previews, fetch: globalThis.fetch, now: Date.now, sleep: async () => {}, log: () => {}, ...overrides };
}

const writes = (stub: Stub) => stub.seen.filter((entry) => entry.method !== "GET");
const live_captions = (stub: Stub) => [...stub.previews].sort((a, b) => a.position - b.position).map((row) => row.caption["en-US"]);

test("nothing is written when the policy and the previews already match", async () => {
  const stub = await start_stub([live_row(1, "a", 0), live_row(2, "b", 1)], "the policy");
  try {
    const results = await run_listing(options_for(stub, wanted(["a", "b"])));
    assert.deepEqual(results.map((result) => result.failure), [undefined, undefined]);
    assert.deepEqual(writes(stub), []);
  } finally {
    await stub.close();
  }
});

test("a different policy is replaced with the file text as it is, a matching one is not", async () => {
  const stub = await start_stub([], "an older text");
  try {
    assert.equal(await sync_privacy_policy(options_for(stub, [])), "replaced");
    assert.equal(stub.policy.text, "the policy\n");
    assert.equal(await sync_privacy_policy(options_for(stub, [])), "unchanged");
    assert.equal(writes(stub).length, 1);
    assert.ok(stub.seen[0]!.path.endsWith("/eula_policy/?show_source=true"), "the live source is read, not the sanitized HTML");
  } finally {
    await stub.close();
  }
});

test("different previews are uploaded and captioned before the first delete, and only the ids read first are deleted", async () => {
  const stub = await start_stub([live_row(1, "old1", 0), live_row(2, "old2", 1)], "the policy");
  try {
    assert.equal(await sync_previews(options_for(stub, wanted(["a", "b", "c"]))), "replaced");
    const order = writes(stub).map((entry) => `${entry.method} ${entry.path.replace(GUID_PATH, "")}`);
    assert.deepEqual(order, ["POST /previews/", "PATCH /previews/900/", "POST /previews/", "PATCH /previews/901/", "POST /previews/", "PATCH /previews/902/", "DELETE /previews/1/", "DELETE /previews/2/"]);
    assert.deepEqual(live_captions(stub), ["caption a", "caption b", "caption c"]);
  } finally {
    await stub.close();
  }
});

test("a different caption order or image size triggers the replace, a same-count set with equal captions and sizes does not", async () => {
  const stub = await start_stub([live_row(1, "a", 0), live_row(2, "b", 1, [640, 400])], "x");
  try {
    assert.equal(await sync_previews(options_for(stub, wanted(["a", "b"]))), "replaced");
    assert.equal(await sync_previews(options_for(stub, wanted(["a", "b"]))), "unchanged");
  } finally {
    await stub.close();
  }
});

for (const [name, method, pattern] of [
  ["the first upload", "POST", /\/previews\/$/],
  ["a caption patch", "PATCH", /\/previews\/900\/$/],
  ["the last caption patch", "PATCH", /\/previews\/902\/$/],
] as const) {
  test(`a failure at ${name} removes what this run uploaded, leaves exactly the old set, and a rerun converges`, async () => {
    const stub = await start_stub([live_row(1, "old1", 0), live_row(2, "old2", 1)], "x");
    try {
      stub.fail_on(method, pattern);
      await assert.rejects(sync_previews(options_for(stub, wanted(["a", "b", "c"]))), /AMO answered 500.*the new previews were removed again/);
      assert.deepEqual(stub.previews.map((row) => row.id), [1, 2], "exactly the old set is live");
      assert.deepEqual(live_captions(stub), ["caption old1", "caption old2"]);
      stub.clear_failures();
      await sync_previews(options_for(stub, wanted(["a", "b", "c"])));
      assert.deepEqual(live_captions(stub), ["caption a", "caption b", "caption c"]);
      assert.equal(stub.previews.length, 3);
    } finally {
      await stub.close();
    }
  });
}

test("a rollback that fails is named in the error with the stuck ids", async () => {
  const stub = await start_stub([live_row(1, "old", 0)], "x");
  try {
    stub.fail_on("PATCH", /\/previews\/901\/$/);
    stub.fail_on("DELETE", /\/previews\/900\/$/);
    await assert.rejects(sync_previews(options_for(stub, wanted(["a", "b"]))), /AMO answered 500 to PATCH.*rollback failed for preview ids 900/);
    assert.deepEqual(stub.previews.map((row) => row.id).sort((a, b) => a - b), [1, 900], "the old preview stays, the stuck one is named");
  } finally {
    await stub.close();
  }
});

test("a new preview whose image size shows up after a few reads is accepted before the deletes", async () => {
  const stub = await start_stub([live_row(1, "old", 0)], "x", 2);
  try {
    const sleeps: number[] = [];
    assert.equal(await sync_previews(options_for(stub, wanted(["a", "b"]), { sleep: async (ms) => void sleeps.push(ms) })), "replaced");
    assert.ok(sleeps.length >= 1 && sleeps.length <= 4, "a short bounded wait");
    assert.deepEqual(live_captions(stub), ["caption a", "caption b"]);
    const last_read = stub.seen.map((entry) => entry.method).lastIndexOf("GET");
    const first_delete = stub.seen.findIndex((entry) => entry.method === "DELETE");
    assert.ok(last_read < first_delete, "the confirming read comes before the first delete");
  } finally {
    await stub.close();
  }
});

test("a new preview that never gets its image size is rolled back, the old set stays and the step fails", async () => {
  const stub = await start_stub([live_row(1, "old1", 0), live_row(2, "old2", 1)], "x", Infinity);
  try {
    const sleeps: number[] = [];
    await assert.rejects(sync_previews(options_for(stub, wanted(["a", "b"]), { sleep: async (ms) => void sleeps.push(ms) })), /did not show their image sizes in time; the new previews were removed again/);
    assert.deepEqual(stub.previews.map((row) => row.id), [1, 2]);
    assert.ok(sleeps.length <= 4 && sleeps.reduce((sum, ms) => sum + ms, 0) <= 10_000, "the wait is bounded");
    const results = await run_listing(options_for(stub, wanted(["a", "b"])));
    assert.equal(results[1]!.step, "previews");
    assert.match(results[1]!.failure!, /image sizes/);
  } finally {
    await stub.close();
  }
});

test("a rerun that finds strays over the cap removes surplus old previews first, never reaches zero and ends with exactly the wanted set", async () => {
  const strays = Array.from({ length: 10 }, (_, index) => live_row(index + 1, index < 5 ? `x${index}` : `y${index}`, index));
  const stub = await start_stub(strays, "x");
  try {
    let least = Infinity;
    const counting_fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const response = await fetch(input, init);
      least = Math.min(least, stub.previews.length);
      return response;
    }) as typeof fetch;
    let most = 0;
    const watching_fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const response = await counting_fetch(input, init);
      most = Math.max(most, stub.previews.length);
      return response;
    }) as typeof fetch;
    await sync_previews(options_for(stub, wanted(["a", "b", "c", "d", "e"]), { fetch: watching_fetch }));
    assert.deepEqual(live_captions(stub), ["caption a", "caption b", "caption c", "caption d", "caption e"]);
    assert.ok(least >= 1, "never zero");
    assert.ok(most <= 10, "never above the assumed cap");
  } finally {
    await stub.close();
  }
});

test("a failure during the deletes keeps the new set live, and a rerun ends with exactly the wanted set and never zero", async () => {
  const stub = await start_stub([live_row(1, "old1", 0), live_row(2, "old2", 1)], "x");
  try {
    stub.fail_on("DELETE", /\/previews\/2\/$/);
    await assert.rejects(sync_previews(options_for(stub, wanted(["a", "b"]))), /AMO answered 500/);
    assert.deepEqual(stub.previews.map((row) => row.id).sort((a, b) => a - b), [2, 900, 901], "old1 is gone, old2 and the new set are live");
    stub.clear_failures();
    let least = Infinity;
    const counting_fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const response = await fetch(input, init);
      least = Math.min(least, stub.previews.length);
      return response;
    }) as typeof fetch;
    await sync_previews(options_for(stub, wanted(["a", "b"]), { fetch: counting_fetch }));
    assert.deepEqual(live_captions(stub), ["caption a", "caption b"]);
    assert.equal(stub.previews.length, 2);
    assert.ok(least >= 1, "the listing never held zero previews");
  } finally {
    await stub.close();
  }
});

test("each request carries its own token, and no token outlives 5 minutes", async () => {
  const stub = await start_stub([live_row(1, "old", 0)], "other");
  let clock = Date.parse("2026-12-10T10:00:00Z");
  try {
    await run_listing(options_for(stub, wanted(["a", "b"]), { now: () => (clock += 120_000) }));
    assert.ok(stub.seen.length >= 6);
    const iats = stub.seen.map((entry) => entry.token.iat as number);
    assert.equal(new Set(iats).size, iats.length, "no two requests share a token");
    assert.equal(new Set(stub.seen.map((entry) => entry.token.jti)).size, stub.seen.length);
    for (const { token } of stub.seen) {
      assert.equal(token.iss, KEY);
      assert.ok((token.exp as number) - (token.iat as number) <= 300);
    }
    const span_s = iats.at(-1)! - iats[0]!;
    assert.ok(span_s > 300, "the run outlasted one token's life, so a single token would have expired");
  } finally {
    await stub.close();
  }
});

test("one failed step does not stop the other, and the failure names the step without a response body", async () => {
  const stub = await start_stub([live_row(1, "old", 0)], "other");
  try {
    stub.fail_on("PATCH", /eula_policy/);
    const results = await run_listing(options_for(stub, wanted(["a"])));
    assert.equal(results[0]!.step, "privacy policy");
    assert.match(results[0]!.failure!, /AMO answered 500 to PATCH/);
    assert.equal(results[1]!.failure, undefined);
    assert.deepEqual(live_captions(stub), ["caption a"]);
    for (const { failure } of results) for (const secret of [KEY, SECRET, "JWT", "eyJ"]) assert.ok(!(failure ?? "").includes(secret));
  } finally {
    await stub.close();
  }
});

function run_cli(base: string, env: Record<string, string> = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script], { env: { PATH: process.env.PATH ?? "", AMO_API_BASE: base, WEB_EXT_API_KEY: KEY, WEB_EXT_API_SECRET: SECRET, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("the command line with real repo files syncs against the stub and never prints the key or a token", async () => {
  const stub = await start_stub([live_row(1, "old", 0)], "other");
  try {
    stub.fail_on("DELETE", /\/previews\/1\/$/);
    const done = await run_cli(stub.base);
    assert.equal(done.code, 1);
    assert.match(done.stderr, /amo_listing: step "previews" failed: AMO answered 500 to DELETE/);
    for (const text of [done.stdout, done.stderr]) for (const secret of [KEY, SECRET, "eyJ", "JWT "]) assert.ok(!text.includes(secret), `output holds ${secret}`);
    assert.equal(stub.policy.text, (await import("node:fs")).readFileSync(`${repo_root}docs/privacy.md`, "utf8"), "the policy step still ran and sent the file as it is");
  } finally {
    await stub.close();
  }
});

test("a missing image fails the previews step only, and an unreadable policy fails the policy step only", async () => {
  const stub = await start_stub([live_row(1, "old", 0)], "other");
  try {
    const missing_image = (): WantedPreview[] => {
      throw new Error("ENOENT: no such file or directory, open 'docs/images/gone.png'");
    };
    const first = await run_listing(options_for(stub, [], { load_previews: missing_image }));
    assert.equal(first[0]!.failure, undefined, "the policy step ran");
    assert.equal(stub.policy.text, "the policy\n");
    assert.match(first[1]!.failure!, /could not read amo\/previews.json and its images: ENOENT/);
    assert.deepEqual(live_captions(stub), ["caption old"], "nothing was changed in the previews");
    const second = await run_listing(options_for(stub, wanted(["a"]), { load_privacy_text: () => { throw new Error("EACCES"); } }));
    assert.match(second[0]!.failure!, /could not read docs\/privacy.md: EACCES/);
    assert.equal(second[1]!.failure, undefined, "the previews step ran");
    assert.deepEqual(live_captions(stub), ["caption a"]);
  } finally {
    await stub.close();
  }
});

test("the command line refuses to run without a key", async () => {
  const done = await run_cli("http://127.0.0.1:1/api/v5/", { WEB_EXT_API_KEY: "", WEB_EXT_API_SECRET: "" });
  assert.equal(done.code, 1);
  assert.match(done.stderr, /needs WEB_EXT_API_KEY and WEB_EXT_API_SECRET/);
});

test("amo/previews.json lists existing 1280x800 PNG stills with a caption each", () => {
  const previews = read_wanted_previews(`${repo_root}amo/previews.json`, repo_root);
  assert.equal(previews.length, 5);
  for (const preview of previews) assert.deepEqual(preview.size, [1280, 800], preview.file_name);
  assert.ok(existsSync(`${repo_root}docs/privacy.md`));
});

test("a file that is not a PNG is refused", () => {
  assert.throws(() => png_size(Buffer.from("GIF89a-not-a-png-file-at-all")), /not a PNG/);
});
