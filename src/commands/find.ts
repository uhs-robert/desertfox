import type { ModuleArgs } from "../shared/browser_module_protocol.ts";
import { NEEDS_MODULE, browser_module_call } from "../background/browser_module_call.ts";
import type { CallResult } from "../background/browser_module_call.ts";
import { show_toast_on_tab } from "../background/browser_deps.ts";
import { cleaned_module_selection } from "../background/selection_ask.ts";
import { MAX_FIND_CHARS } from "../shared/find_line.ts";
import type { StripFindStep } from "../shared/find_line.ts";
import { STRIP_FIND_STEPS } from "../shared/find_line.ts";
import type { FindDirection } from "../shared/find_line.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import type { CommandContext, ParamDef } from "../shared/command.ts";
import { define } from "../shared/registry/builtin.ts";
import { ignore_refusal, refused_as } from "../shared/swallow.ts";

define("find.open", {
  name: "find",
  completion: "hidden",
  modes: ["normal", "caret", "visual", "visual_line", "item"],
  label: "Find",
  intent: "Search the page text as you type. Enter keeps the match. In normal and item mode it also focuses the link, button or other element that `f` can click around the match, so Enter again clicks it and Shift+Enter opens a link in a background tab. An element that only takes the focus, and text on a disabled button, count as plain text. Escape clears the highlights and keeps the search and the current match as your position. The text is a regular expression, and a capital letter makes it match case. In caret mode the caret goes to the match. In visual mode the caret end goes to the match and the anchor stays. With `--word` there is no line: it searches the word under the caret, or the selected text in visual mode.",
  params: [{ name: "direction", type: "enum", values: ["forward", "backward"], default: "forward", value_labels: { backward: "backward" }, description: { backward: "Search up the page, and let n go up." } },
    { name: "source", type: "enum", values: ["typed", "word"], default: "typed", value_labels: { word: "word" }, description: { word: "Search the word or selection at the caret." } },
  ],
  bridge: false,
  runs_in: "content",
  repeatable: false,
  bundle: "caret",
  // `3*` goes to the third match. The line (`/`) ignores the count.
  count: "repeat",
  counts_itself: true,
});

define("find.next", {
  completion: "hidden",
  modes: ["normal", "caret", "visual", "visual_line", "item"],
  label: "Next match",
  intent: "Go to the next match of the last search. It goes the way the search was started. In caret mode the caret goes to the match. In visual mode the caret end goes to the match and the anchor stays.",
  bridge: false,
  runs_in: "content",
  bundle: "caret",
  jumps: true,
  count: "repeat",
  counts_itself: true,
});

define("find.prev", {
  completion: "hidden",
  modes: ["normal", "caret", "visual", "visual_line", "item"],
  label: "Previous match",
  intent: "Go to the previous match of the last search. It goes against the way the search was started. In caret mode the caret goes to the match. In visual mode the caret end goes to the match and the anchor stays.",
  bridge: false,
  runs_in: "content",
  bundle: "caret",
  jumps: true,
  count: "repeat",
  counts_itself: true,
});

// Find on a page the page code does not serve (see `LOCKED_VARIANTS` in shared/browser_module_scope.ts). The text goes through the browser module to Firefox's Finder, which matches plain text: no pattern, no smart case, no incremental highlight.
// The schema's regular expression has no `u` flag, so a surrogate pair is matched whole to count code points, as the cleaning and the module do. U+2028 and U+2029 are not control or format characters, so they pass.
export const FIND_TEXT_PATTERN = `^(?:[^\\x00-\\x1f\\x7f-\\x9f\\xad\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\ufeff\\ud800-\\udfff]|[\\ud800-\\udbff][\\udc00-\\udfff]){1,${MAX_FIND_CHARS}}$`;
const FIND_DIRECTIONS = ["forward", "backward"] as const satisfies readonly FindDirection[];
const SHOWN_TEXT_CHARS = 40;
export const FIND_PRIVATE_REFUSAL = "Find is off in private tabs";
export const FIND_NEEDS_NEWER_MODULE = "Find does not run in your browser module. Run :browser_module.update, then restart Firefox";

// The Finder's `nsITypeAheadFind` codes.
const FINDER_NOT_FOUND = 1;
const FINDER_WRAPPED = 2;
// The most Finder calls one counted `n` makes when the total is capped and so cannot drop whole laps. Each call is a round trip to the browser module, so a huge count must not run on.
const MAX_FINDER_STEPS = 100;

export type FindReply = { result: number; current: number; total: number; limit: number };

// The module's reply, foreign input: whole numbers in the fields this reads, and anything else is no reply.
export function find_reply_of(value: string | undefined): FindReply | undefined {
  let reply: unknown;
  try {
    reply = JSON.parse(value ?? "");
  } catch {
    return undefined;
  }
  const { result, current, total, limit } = (typeof reply === "object" && reply !== null ? reply : {}) as Record<string, unknown>;
  const whole = (item: unknown): item is number => typeof item === "number" && Number.isSafeInteger(item);
  return whole(result) && whole(current) && whole(total) && whole(limit) ? { result, current, total, limit } : undefined;
}

// The toast of one find: the place among the matches, or that there is none. A count the Finder did not give leaves the plain word.
// A total at the Finder's limit stands for "that many or more". The in-process Finder reports it as -1.
export function find_toast_of(reply: FindReply, text: string): { message: string; kind: "info" | "warning" } {
  if (reply.result === FINDER_NOT_FOUND) return { message: text === "" ? "No match" : `No match for ${JSON.stringify([...text].slice(0, SHOWN_TEXT_CHARS).join(""))}`, kind: "warning" };
  const wrapped = reply.result === FINDER_WRAPPED ? " (wrapped)" : "";
  if (reply.current < 1 || reply.limit < 1) return { message: `Found${wrapped}`, kind: "info" };
  const capped = reply.total < 0 || reply.total >= reply.limit;
  return { message: `${reply.current}/${capped ? reply.limit : reply.total}${capped ? "+" : ""}${wrapped}`, kind: "info" };
}

// A strip find has at most one match per tab, so this stands for "no limit" in the toast's count.
const STRIP_FIND_LIMIT = 1_000_000;

export type FindPageDeps = {
  is_private: (ctx: CommandContext) => Promise<boolean>;
  // The command line over the tab as a find line, or false when no panel opened.
  open_find_line: (tab_id: number, direction: FindDirection) => Promise<boolean>;
  call: (kind: string, args: Record<string, number | string>) => Promise<CallResult>;
  // The text selected on a parent-process about: page, or undefined where the module cannot read one.
  read_selection: (tab_id: number) => Promise<string | undefined>;
  toast: (ctx: CommandContext, message: string, kind: "info" | "warning") => Promise<void>;
};

export function make_find_page_handlers(deps: FindPageDeps) {
  const tab_of = (ctx: CommandContext): number => {
    if (ctx.tab_id === undefined) throw new RuntimeRefusal("No page to search");
    return ctx.tab_id;
  };
  const refusal_of = (error: string): RuntimeRefusal => {
    if (error === NEEDS_MODULE) return new RuntimeRefusal(`Find on this page ${NEEDS_MODULE.toLowerCase()}`);
    // A module before find refuses the kind, or an arg of it, with the core's fixed words.
    return new RuntimeRefusal(/allow list|has the wrong shape|no handler/.test(error) ? FIND_NEEDS_NEWER_MODULE : error);
  };
  const reply_of = (answer: CallResult): FindReply => {
    if (!answer.ok) throw refusal_of(answer.error);
    const reply = find_reply_of(answer.value);
    if (!reply) throw new RuntimeRefusal("The browser module gave no answer to the find");
    return reply;
  };
  const show = async (ctx: CommandContext, answer: CallResult, text: string): Promise<void> => {
    const toast = find_toast_of(reply_of(answer), text);
    await deps.toast(ctx, toast.message, toast.kind);
  };
  const search_call = (tab_id: number, text: string, direction: FindDirection): Promise<CallResult> => deps.call("find.search", { tab_id, text, backwards: direction === "backward" ? 1 : 0 });
  const text_search = async (ctx: CommandContext, text: string, direction: FindDirection): Promise<void> => {
    const tab_id = tab_of(ctx);
    if (await deps.is_private(ctx)) throw new RuntimeRefusal(FIND_PRIVATE_REFUSAL);
    await show(ctx, await search_call(tab_id, text, direction), text);
  };
  // The Finder steps one match per call, so a count is that many calls with one toast at the end. `first` is the reply that landed on the first match. A lap of the matches lands where it started, so once the first reply names an exact total, a count above it drops its whole laps. A total at the limit is only a lower bound, so such a page runs at most MAX_FINDER_STEPS calls in all.
  const walk_with_count = async (ctx: CommandContext, tab_id: number, reverse: boolean, first: FindReply, text: string): Promise<void> => {
    let reply = first;
    let wrapped = reply.result === FINDER_WRAPPED;
    let remaining = Math.max(1, ctx.count ?? 1) - 1;
    const exact_total = reply.total > 0 && reply.total < reply.limit;
    if (exact_total && remaining >= reply.total) wrapped = true;
    remaining = exact_total ? remaining % reply.total : Math.min(remaining, MAX_FINDER_STEPS - 1);
    while (remaining-- > 0 && reply.result !== FINDER_NOT_FOUND) {
      reply = reply_of(await deps.call("find.again", { tab_id, reverse: reverse ? 1 : 0 }));
      wrapped ||= reply.result === FINDER_WRAPPED;
    }
    const toast = find_toast_of(wrapped && reply.result !== FINDER_NOT_FOUND ? { ...reply, result: FINDER_WRAPPED } : reply, text);
    await deps.toast(ctx, toast.message, toast.kind);
  };
  return {
    // The strip find line's keys: each typed text, Enter and Escape go to the module, which owns the matches. Only Enter toasts, with the page find's words.
    strip: async (ctx: CommandContext, args: { step: StripFindStep; text: string }): Promise<void> => {
      const tab_id = tab_of(ctx);
      if (await deps.is_private(ctx)) throw new RuntimeRefusal(FIND_PRIVATE_REFUSAL);
      const answer = await deps.call("strip_find.search", { tab_id, text: args.text, step: STRIP_FIND_STEPS.indexOf(args.step) });
      if (args.step === "commit") await show(ctx, answer, args.text);
      else if (!answer.ok) throw refusal_of(answer.error);
    },
    // `/` and `?` open the find line. `*` and `#` search the selected text at once.
    open: async (ctx: CommandContext, args: { direction: FindDirection; source: "typed" | "word" }): Promise<void> => {
      const tab_id = tab_of(ctx);
      if (await deps.is_private(ctx)) throw new RuntimeRefusal(FIND_PRIVATE_REFUSAL);
      if (args.source === "typed") {
        if (!(await deps.open_find_line(tab_id, args.direction))) throw new RuntimeRefusal("The find line needs the browser module's command line panel");
        return;
      }
      const selected = (await deps.read_selection(tab_id))?.trim().replace(/\s+/g, " ");
      if (selected === undefined) throw new RuntimeRefusal("The browser module could not read the selection here");
      if (selected === "") throw new RuntimeRefusal("Select a word first");
      // A count (`3*`) searches, then steps on in the same direction, so the toast names the third match.
      const text = [...selected].slice(0, MAX_FIND_CHARS).join("");
      await walk_with_count(ctx, tab_id, false, reply_of(await search_call(tab_id, text, args.direction)), text);
    },
    text: (ctx: CommandContext, args: { text: string; direction: FindDirection }): Promise<void> => text_search(ctx, args.text, args.direction),
    again: async (ctx: CommandContext, reverse: boolean): Promise<void> => {
      const tab_id = tab_of(ctx);
      if (await deps.is_private(ctx)) throw new RuntimeRefusal(FIND_PRIVATE_REFUSAL);
      await walk_with_count(ctx, tab_id, reverse, reply_of(await deps.call("find.again", { tab_id, reverse: reverse ? 1 : 0 })), "");
    },
  };
}

export type StripFindDeps = {
  is_private: (tab_id: number) => Promise<boolean>;
  // The command line over the tab as a strip find line, or false when no panel opened.
  open_line: (tab_id: number) => Promise<boolean>;
  refuse: (tab_id: number, message: string) => Promise<unknown>;
  toast: (tab_id: number, message: string, kind: "info" | "warning") => Promise<void>;
};

// What the module sends from the vertical strip. The tab id is a fact chrome read. A refusal is a notice and no throw, since the key is already taken. A refused kind (an older DesertFox) is what sends the module back to Firefox's all tabs panel.
export function create_strip_find_handlers(deps: StripFindDeps) {
  const whole = (value: unknown, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
  return {
    "strip_find.ask": async (args: ModuleArgs): Promise<void> => {
      const tab_id = args.tab_id;
      if (typeof tab_id !== "number" || !Number.isInteger(tab_id)) throw new RuntimeRefusal("No tab to search from");
      if (await deps.is_private(tab_id)) return void (await deps.refuse(tab_id, FIND_PRIVATE_REFUSAL));
      if (!(await deps.open_line(tab_id))) await deps.refuse(tab_id, "The find line needs the browser module's command line panel");
    },
    "strip_find.report": async (args: ModuleArgs): Promise<void> => {
      const { tab_id, result, current, total } = args;
      if (typeof tab_id !== "number" || !Number.isInteger(tab_id) || !whole(result, FINDER_WRAPPED) || !whole(current, STRIP_FIND_LIMIT) || !whole(total, STRIP_FIND_LIMIT)) return;
      if (await deps.is_private(tab_id)) return void (await deps.refuse(tab_id, FIND_PRIVATE_REFUSAL));
      const toast = find_toast_of({ result, current, total, limit: STRIP_FIND_LIMIT }, "");
      await deps.toast(tab_id, toast.message, toast.kind);
    },
  };
}

// `main.ts` wires the panel once it has built it, as it does for the tab insert hold.
let open_find_line: FindPageDeps["open_find_line"] | undefined;
export const wire_find_line = (open: FindPageDeps["open_find_line"]): void => void (open_find_line = open);
let open_strip_find_line: StripFindDeps["open_line"] | undefined;
export const wire_strip_find_line = (open: StripFindDeps["open_line"]): void => void (open_strip_find_line = open);

const find_page = make_find_page_handlers({
  is_private: async (ctx) => ctx.tab_id !== undefined && (await ignore_refusal(browser.tabs.get(ctx.tab_id)))?.incognito === true,
  open_find_line: async (tab_id, direction) => (open_find_line ? refused_as(open_find_line(tab_id, direction), false) : false),
  call: (kind, args) => browser_module_call.call(kind, args),
  read_selection: async (tab_id) => {
    const read = await browser_module_call.call("selection.read", { tab_id });
    return read.ok ? cleaned_module_selection(read.value ?? "") : undefined;
  },
  toast: (ctx, message, kind) => show_toast_on_tab(ctx, "find_page", message, kind),
});

const is_private_tab = async (tab_id: number): Promise<boolean> => (await ignore_refusal(browser.tabs.get(tab_id)))?.incognito === true;

// The module's two messages of the strip find. `main.ts` hands them to the browser module's handler list, with the notice of a refusal.
export const make_strip_find_handlers = (refuse: StripFindDeps["refuse"]) =>
  create_strip_find_handlers({
    is_private: is_private_tab,
    open_line: async (tab_id) => (open_strip_find_line ? refused_as(open_strip_find_line(tab_id), false) : false),
    refuse,
    toast: (tab_id, message, kind) => show_toast_on_tab({ tab_id }, "find_strip", message, kind),
  });

const FIND_DIRECTION_PARAM = { name: "direction", type: "enum", values: FIND_DIRECTIONS, default: "forward", value_labels: { backward: "backward" }, description: { backward: "Search up the page, and let n go up." } } as const satisfies ParamDef;

define("find.page", {
  completion: "hidden",
  label: "Find",
  intent: "Find text on a page with no page code. The line asks for plain text, and on Enter Firefox's Finder selects the match. A toast gives its place among the matches. With `--word` it searches the selected text of an about: page.",
  params: [FIND_DIRECTION_PARAM, { name: "source", type: "enum", values: ["typed", "word"], default: "typed", value_labels: { word: "word" }, description: { word: "Search the selected text." } }],
  bridge: false,
  runs_in: "background",
  repeatable: false,
  // `3*` and `3#` go to the third match. The typed line ignores the count.
  count: "repeat",
  counts_itself: true,
  run: (ctx, args) => find_page.open(ctx, args),
});

define("find.strip", {
  completion: "hidden",
  label: "Find tabs",
  intent: "Find tabs in the vertical tab strip by title or address. The strip find line runs it: each typed text highlights the matches, Enter focuses the first one and Escape clears the highlight.",
  params: [
    { name: "step", type: "enum", values: STRIP_FIND_STEPS, default: "type", value_labels: { commit: "commit", end: "end" }, description: { commit: "Focus the first match.", end: "Clear the highlight and keep the text for n and N." } },
    { name: "text", type: "string", optional: true, pattern: FIND_TEXT_PATTERN, description: "Match this text in tab titles and addresses." },
  ],
  bridge: false,
  runs_in: "background",
  repeatable: false,
  run: (ctx, args) => find_page.strip(ctx, args),
});

define("find.page_text", {
  completion: "hidden",
  label: "Find text",
  intent: "Search a page with no page code. The find line runs it on Enter.",
  params: [{ name: "text", type: "string", pattern: FIND_TEXT_PATTERN, description: "Search for this text." }, FIND_DIRECTION_PARAM],
  bridge: false,
  runs_in: "background",
  repeatable: false,
  run: (ctx, args) => find_page.text(ctx, args),
});

define("find.page_next", {
  completion: "hidden",
  label: "Next match",
  intent: "Go to the next match on a page with no page code. It goes the way the search was started. A count steps that many times, and one toast gives the last place.",
  bridge: false,
  runs_in: "background",
  count: "repeat",
  counts_itself: true,
  run: (ctx) => find_page.again(ctx, false),
});

define("find.page_prev", {
  completion: "hidden",
  label: "Previous match",
  intent: "Go to the previous match on a page with no page code. It goes against the way the search was started. A count steps that many times, and one toast gives the last place.",
  bridge: false,
  runs_in: "background",
  count: "repeat",
  counts_itself: true,
  run: (ctx) => find_page.again(ctx, true),
});
