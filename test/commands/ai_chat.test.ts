import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { browser_module_call } from "../../src/background/browser_module_call.ts";
import type { CallResult } from "../../src/background/browser_module_call.ts";
import { BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATUS_STORAGE_KEY, EXTENSION_TO_MODULE_KINDS, validate_message } from "../../src/shared/browser_module_protocol.ts";
import { chat_too_long_refusal, cleaned_chat_text, CHAT_NO_TEXT_REFUSAL, CHAT_PRIVATE_REFUSAL } from "../../src/commands/ai_chat.ts";
import { MODULE_FEATURES } from "../../src/shared/browser_module_levels.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";
import type { CommandContext } from "../../src/shared/command.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { hello_of } from "../support/module_hello.ts";

const ctx: CommandContext = { tab_id: 1, window_id: 1, frame_id: 0, mode: "normal" };
const NEWER = "Needs a newer browser module. Run :browser_module.update, then restart Firefox";

// Runs the command with a tab (private or not), a module status and hello in the session store, and a module that answers `answer`.
async function run_ask(args: Record<string, unknown>, { incognito = false, status = { result: "matched" } as unknown, hello = hello_of() as unknown, answer = { ok: true } as CallResult, tab_id = 1 as number | null, tab_gone = false } = {}): Promise<{ sent: string[]; refusal?: string }> {
  const globals = globalThis as { browser?: unknown };
  const saved_browser = globals.browser;
  const saved_call = browser_module_call.call;
  const stored: Record<string, unknown> = { [BROWSER_MODULE_STATUS_STORAGE_KEY]: status ?? undefined, [BROWSER_MODULE_HELLO_STORAGE_KEY]: hello ?? undefined };
  globals.browser = { tabs: { get: async () => (tab_gone ? Promise.reject(new Error("Invalid tab ID")) : { incognito }) }, storage: { session: { get: async (key: string) => (stored[key] === undefined ? {} : { [key]: stored[key] }) } } };
  const sent: string[] = [];
  browser_module_call.call = async (kind, call_args) => (sent.push(`${kind} ${JSON.stringify(call_args)}`), answer);
  try {
    await registry.get("ai_chat.ask")!.run!({ ...ctx, tab_id: tab_id ?? undefined }, args as never);
    return { sent };
  } catch (error) {
    assert.ok(error instanceof RuntimeRefusal, String(error));
    return { sent, refusal: error.message };
  } finally {
    browser_module_call.call = saved_call;
    globals.browser = saved_browser;
  }
}

test("the ask sends the prompt and the cleaned text, and the request passes the module's message check", async () => {
  const run = await run_ask({ prompt: "quiz", text: " a\r\nb\tc\u0000 " });
  assert.deepEqual(run, { sent: ['ai_chat.ask {"prompt":"quiz","text":"a\\nb c"}'] });
  assert.ok(validate_message({ v: 1, id: "m1", kind: "ai_chat.ask", args: { prompt: "quiz", text: "a\nb c" } }, EXTENSION_TO_MODULE_KINDS).ok);
  assert.deepEqual((await run_ask({ prompt: "", text: "x" })).sent, ['ai_chat.ask {"prompt":"explain","text":"x"}'], "no prompt means explain");
});

test("the text keeps its line breaks and loses every other control and format character", () => {
  assert.equal(cleaned_chat_text("one\ntwo\r\nthree\rfour five six"), "one\ntwo\nthree\nfour\nfive\nsix");
  assert.equal(cleaned_chat_text("a\tb\u0007c​d‮e­f"), "a bcdef");
  assert.equal(cleaned_chat_text("\n  keep\n\nthis \n"), "keep\n\nthis");
});

test("a selection over 8192 characters is refused with its size and nothing is sent, and 8192 goes through", async () => {
  assert.deepEqual(await run_ask({ prompt: "explain", text: "x".repeat(8193) }), { sent: [], refusal: chat_too_long_refusal(8193) });
  assert.match(chat_too_long_refusal(8193), /at most 8192 .* 8193 are selected/);
  // The count is of the cleaned text, so a tab or a trimmed edge does not tip it over.
  assert.equal((await run_ask({ prompt: "explain", text: `  ${"x".repeat(8192)}\n` })).refusal, undefined);
  assert.equal((await run_ask({ prompt: "explain", text: "😀".repeat(8192) })).refusal, undefined, "a count of code units refused emoji");
  assert.deepEqual(await run_ask({ prompt: "explain", text: " \u0000\n " }), { sent: [], refusal: CHAT_NO_TEXT_REFUSAL });
});

test("a private tab is refused before the text goes anywhere, and so is a call with no tab", async () => {
  assert.deepEqual(await run_ask({ prompt: "explain", text: "secret" }, { incognito: true }), { sent: [], refusal: CHAT_PRIVATE_REFUSAL });
  assert.deepEqual(await run_ask({ prompt: "explain", text: "x" }, { tab_id: null }), { sent: [], refusal: "No page to ask about" });
});

test("a tab that cannot be read is refused, since it may have been private", async () => {
  assert.deepEqual(await run_ask({ prompt: "explain", text: "secret" }, { tab_gone: true }), { sent: [], refusal: "The tab is gone" });
});

test("a missing or older module is named, and the module's own refusal shows as it is", async () => {
  const text = { prompt: "explain", text: "x" };
  assert.deepEqual(await run_ask(text, { status: null, hello: null }), { sent: [], refusal: "Needs the browser module" });
  const before = MODULE_FEATURES.panes.chat_ask - 1;
  assert.deepEqual(await run_ask(text, { hello: hello_of({ level: before }) }), { sent: [], refusal: NEWER });
  assert.equal((await run_ask(text, { answer: { ok: false, error: "Choose a chatbot in Firefox first" } })).refusal, "Choose a chatbot in Firefox first");
  assert.equal((await run_ask(text, { answer: { ok: false, error: "Not supported in this Firefox version" } })).refusal, "Not supported in this Firefox version");
});

test("ga asks in both visual modes, takes a prompt, and the text is not a param the user types a pattern for", () => {
  for (const mode of ["visual", "visual_line"] as const) assert.deepEqual(DEFAULT_KEYMAP[mode]!["ga"], { id: "visual.act", args: { action: "ask" }, label: "Ask the chatbot" }, mode);
  const act = registry.get("visual.act")!;
  assert.equal(check_args(act, { action: "ask" }).ok, true);
  assert.equal(check_args(act, { action: "ask", prompt: "proofread" }).ok, true);
  assert.equal(check_args(act, { action: "ask", prompt: "custom" }).ok, false);
  for (const action of ["yank", "swap", "search"]) assert.equal(check_args(act, { action, prompt: "quiz" }).ok, false, `${action} took a prompt`);
  assert.equal(check_args(act, { action: "yank" }).ok, true);
  assert.equal(check_args(registry.get("ai_chat.ask")!, { prompt: "summarize", text: "x" }).ok, true);
  assert.equal(registry.get("ai_chat.ask")!.bridge, false);
});
