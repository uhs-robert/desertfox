// The one entry for run requests: content scripts, Firefox shortcuts and later callers.

import type { CheckedArgs, CommandContext, CommandDef, ContextSource, ContextSourceName, Mode } from "../shared/command.ts";
import type { BoundInvocation } from "../shared/invocation.ts";
import type { Outcome, Refusal, RunResponse, BackgroundToContent } from "../shared/messages/index.ts";
import { check_args } from "../shared/registry/check_args.ts";
import type { EnumSources } from "../shared/registry/check_args.ts";
import { is_context_source } from "../shared/registry/params.ts";
import { prompt_text } from "../shared/registry/print_command.ts";
import { apply_count } from "./count.ts";
import type { RepeatMemory } from "./repeat_memory.ts";
import { create_step_recorder, type RecordStep } from "./record_step.ts";
import { place_in_tab, type JumpEntry } from "../shared/jump_names.ts";
import { ignore_refusal, keep_chain, refused_as, warn_and_go } from "../shared/swallow.ts";
import { command_in_surface, is_surface_frame, place_of, REFUSED_CHAT_MESSAGE } from "./surfaces.ts";
import type { SurfaceKind } from "./surfaces.ts";

export type ActiveTab = { tab_id: number; window_id: number; url: string | undefined; incognito?: boolean };

export type RouterDeps = {
  get_command: (command_id: string) => CommandDef | undefined;
  // With a command, only the sources its params read need to be filled. Without one, every source.
  get_enum_sources: (command?: CommandDef) => Promise<EnumSources>;
  // The active tab of the focused window, or of the given window.
  active_tab: (window_id?: number) => Promise<ActiveTab | undefined>;
  // Undefined when the tab is gone.
  get_tab: (tab_id: number) => Promise<ActiveTab | undefined>;
  // The frame defaults to the top one.
  has_content_script: (tab_id: number, frame_id?: number) => Promise<boolean>;
  // Undefined when the content script cannot answer.
  ask_selection: (tab_id: number, frame_id: number) => Promise<string | undefined>;
  // True when the command runs with the param empty on this tab, so an empty selection runs it instead of opening the command line.
  runs_with_empty: (command_id: string, args: CheckedArgs, param: string, context: CommandContext) => Promise<boolean>;
  // Whether an address is a page of another add-on.
  is_other_addon_page: (address: string | undefined) => boolean;
  read_clipboard: () => Promise<string>;
  // The scroll offset of the top frame's page, read through the `page` bundle (loaded on first use), with the address of the page that answered. Undefined when the page cannot answer.
  read_offset: (tab_id: number) => Promise<PageOffset | undefined>;
  // Puts a place in the jump list of the window. Rejects for an address the list refuses.
  record_jump: (window_id: number, is_private: boolean, entry: JumpEntry) => Promise<unknown>;
  // The title of the bookmark at this address, undefined when there is none.
  bookmark_title: (url: string | undefined) => Promise<string | undefined>;
  // The query of the search results page at this address, undefined when it is no engine's results page.
  search_query: (url: string | undefined) => Promise<string | undefined>;
  has_permission: (permission: string) => Promise<boolean>;
  send_to_tab: (tab_id: number, message: BackgroundToContent, frame_id?: number) => Promise<unknown>;
  // Opens the command line in the frame with the text typed in. Rejects when the tab has no content script. `from_addon`: the text can come from a page of another add-on, whatever the tab shows by now.
  open_cmdline: (tab_id: number, frame_id: number, text: string, from_addon?: boolean) => Promise<unknown>;
  show_refusal: (tab_id: number | undefined, refusal: Refusal, frame_id?: number) => Promise<unknown>;
  // True while the user has DesertFox turned off.
  is_disabled: () => Promise<boolean>;
  // What `.` replays. A nested snippet router gets a no-op, so only the outermost request counts.
  repeat_memory: RepeatMemory;
  // Replaces the `.` recorder, for a caller that records every step.
  record_step?: RecordStep;
  // Runs a content command on a tab with no content script through the browser module, or says nothing (undefined) for a command it does not serve. Only asked after the send to the tab failed.
  run_without_page?: (command_id: string, args: CheckedArgs, tab_id: number, from_panel: boolean) => Promise<Outcome | undefined>;
  // Gets the time one background command took from the start of its step to its answer, for `debug.perf`.
  record_timing?: (command_id: string, ms: number) => void;
};

export type RouteRequest = {
  invocations: BoundInvocation[];
  mode: Mode;
  // The tab the caller says it came from. The first step runs there while it exists. Later steps follow the active tab.
  sender_tab_id?: number;
  // A held key's repeat. Focus moves to a new tab only after the async switch, so repeats still sent from the old tab would all
  // resolve against it. A repeat runs in the active tab instead.
  repeat?: true;
  // Set by the repeat queue: the window the repeat was queued in. Focus may have moved to another window by the time it runs.
  // Set for a surface: the window that shows it, which every step stays in.
  window_id?: number;
  // Set for a surface: the privacy of the tab its call was checked against.
  is_private?: boolean;
  // Set for a surface: its kind, which decides its own keys and whether a key runs on the tab.
  surface_kind?: SurfaceKind;
  frame_id?: number;
  // Set by the router alone, for a key of a surface that runs on the tab its window shows: the surface's frame, where the selection is.
  walked_from?: number;
  // Set for a request from a page's content script, and carried to every step's context (`CommandContext.from_page`).
  from_page?: true;
  // Set when the request came from a page of another add-on, by the sender the browser named. The router also sets it for the recorders when a tab it reads for a step shows such a page.
  from_addon?: true;
  // Set when the command line submitted the request (`CommandContext.from_line`).
  from_line?: true;
  // Set when the background checked that the line is open (`CommandContext.from_open_line`).
  from_open_line?: true;
  // Set only for a request the command line panel's own page sent: the background checked its sender, which the `from_line` of a message body does not prove.
  from_panel?: true;
  // Set by keys and Firefox shortcuts: a missing value opens the command line. A snippet's `desertfox.run` leaves it
  // unset and gets the validation failure instead, because nobody is there to type.
  may_prompt?: boolean;
  // The request runs but does not replace what `.` repeats.
  skip_repeat?: boolean;
  // Set by a macro replay: page steps run as a held key's repeats do, so a scroll jumps and a mark after it saves where it ended.
  instant?: boolean;
  // Asked when a content step gets no reply because the page unloaded. True means the step did its work and the page left, so it is done.
  lost_reply_is_done?: () => Promise<boolean>;
  // Set by a macro replay: the step's number, which a refusal for a missing page names.
  macro_step?: number;
};

export type Router = { run: (request: RouteRequest) => Promise<RunResponse> };

// `lost`: a surface whose window closed or differs in privacy from its call, so no step may run.
type Now = { active: ActiveTab | undefined; context: CommandContext; sender_gone: boolean; lost: boolean };
// The pages the steps of one request ran on so far.
type Pages = { from_addon: boolean };

const done: Outcome = { ok: true };
const cancelled: Outcome = { ok: true, cancelled: true };
const refuse = (message: string): Outcome => ({ ok: false, message });
const NO_PAGE = "a page DesertFox runs on";
const LOST = "The window of this panel is gone";
// A page that does not answer the offset read must not hold the command: it runs and records nothing.
export const JUMP_READ_TIMEOUT_MS = 1000;

export type PageOffset = { x: number; y: number; url: string };

// The place the top page of a tab on `tab_url` stands, or nothing when the read fails or takes longer than `JUMP_READ_TIMEOUT_MS`.
// The read can load `page.js`, and a page that loaded in the tab meanwhile answers for itself, not for `tab_url`, so that answer is nothing too.
export async function read_place_in_time(read: Promise<PageOffset | undefined>, tab_url: string): Promise<JumpEntry | undefined> {
  let timer: number | undefined;
  const waited = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, JUMP_READ_TIMEOUT_MS);
  });
  const offset = await Promise.race([refused_as(read, undefined), waited]).finally(() => clearTimeout(timer));
  return offset && place_in_tab(offset, tab_url);
}

// What a content script answers to a request that waits on the user. No answer is done: an older script answers nothing.
function outcome_of_reply(reply: unknown): Outcome {
  const outcome = reply as Outcome | undefined;
  const is_outcome = typeof outcome === "object" && (outcome?.ok === true || (outcome?.ok === false && typeof outcome.message === "string"));
  return is_outcome ? outcome : done;
}

// The refusal text when the count prefix is over the command's `repeat_limit`.
// A prompt step that may prompt opens the line and drops its count, so it is never over.
function over_repeat_limit(command: CommandDef | undefined, invocation: BoundInvocation, may_prompt: boolean | undefined): string | undefined {
  const limit = command?.repeat_limit;
  if (limit === undefined || (invocation.prompt && may_prompt) || invocation.count === undefined || invocation.count <= limit) return undefined;
  return `A count of ${invocation.count} is over the limit of ${limit} for ${invocation.id}`;
}

const MAX_PENDING_REPEATS = 2;

export function create_router(deps: RouterDeps): Router {
  const record_step = deps.record_step ?? create_step_recorder(deps);

  // Read at run time: an earlier step or repeat can change which tab is active. The first step is pinned to the sender, because
  // the active tab can change between the key press and this read. A sender that is gone falls back to the active tab, and so does a repeat.
  async function read_now(request: RouteRequest, pin_to_sender: boolean, pages: Pages): Promise<Now> {
    const pinned = pin_to_sender && request.repeat !== true && request.sender_tab_id !== undefined;
    const in_surface = is_surface_frame(request.walked_from ?? request.frame_id);
    const sender_now = pinned ? await ignore_refusal(deps.get_tab(request.sender_tab_id!)) : undefined;
    // A tab that left the surface's window is no longer the one it shows.
    const sender = in_surface && sender_now?.window_id !== request.window_id ? undefined : sender_now;
    const active = sender ?? (await deps.active_tab(request.window_id));
    const lost = in_surface && (request.window_id === undefined || active?.window_id !== request.window_id || (active?.incognito === true) !== (request.is_private === true));
    if (deps.is_other_addon_page(active?.url)) pages.from_addon = true;
    const tab_id = active?.tab_id ?? request.sender_tab_id;
    // The sender frame exists only in the sender tab. Another tab gets its top frame.
    const same_tab = tab_id !== undefined && tab_id === request.sender_tab_id;
    // A surface is in no tab, so it stays the target whatever tab the window shows by now.
    const frame_id = same_tab || is_surface_frame(request.frame_id) ? (request.frame_id ?? 0) : 0;
    const context: CommandContext = { tab_id, window_id: active?.window_id, frame_id, mode: request.mode, ...(request.from_page && { from_page: true }), ...(request.from_line && { from_line: true }), ...(request.from_open_line && { from_open_line: true }) };
    return { active, context, sender_gone: pinned && sender === undefined, lost };
  }

  async function run_now(requested: RouteRequest): Promise<RunResponse> {
    // Keys stop in the page, so this catches what does not come from a key: a slot chord, a snippet call, a line that was open.
    if (await deps.is_disabled()) return { ok: false, refusal: { id: "desertfox.off", message: "DesertFox is off" } };
    // Read before any step: window.new, window.close and tab.attach change which tab is active.
    const first_started_ms = performance.now();
    const in_surface = is_surface_frame(requested.frame_id);
    const place = in_surface ? place_of(requested.invocations, deps.get_command, requested.surface_kind) : undefined;
    if (in_surface && place === undefined) {
      // A panel stays silent. The chatbot's page says so, where the silence is the complaint.
      if (requested.surface_kind === "chat" && requested.sender_tab_id !== undefined) await deps.show_refusal(requested.sender_tab_id, { id: requested.invocations[0]?.id ?? "desertfox", message: REFUSED_CHAT_MESSAGE.message }, requested.frame_id);
      return { ok: true };
    }
    const request = place === undefined ? requested : { ...requested, may_prompt: false, invocations: requested.invocations.map((invocation) => ({ ...invocation, ...command_in_surface(invocation) })), ...(place === "tab" && { frame_id: 0, walked_from: requested.frame_id! }) };
    // The page code of a surface hears nothing of the tab.
    const answer = (response: RunResponse): RunResponse => (place === "tab" ? { ok: true } : response);
    // The chatbot's page is a web page: its text follows the web page rule.
    const pages: Pages = { from_addon: request.from_addon === true || (in_surface && request.surface_kind !== "chat") };
    const first_now = await read_now(request, true, pages);
    const is_private = first_now.active?.incognito === true;
    const held_repeat = request.repeat === true;
    // Neither `.` nor a macro keeps what a key did in a surface or what the command line ran on tab ids, also when it failed.
    const skip_repeat = request.skip_repeat === true || in_surface;
    const unrecorded = skip_repeat && { skip_repeat };
    const prompted = new Set<BoundInvocation>();
    const fail_at = async (index: number, message: string): Promise<RunResponse> => {
      await record_step(request.invocations, { ok: false, message, failed_step: index }, { is_private, from_addon: pages.from_addon, held_repeat, ...unrecorded });
      const refusal: Refusal = { id: request.invocations[index]!.id, message };
      const { active, context, sender_gone, lost } = await read_now(request, index === 0, pages);
      // The tab that is left to show it is not one the panel's window shows.
      if (place === "tab" && lost) return answer({ ok: false, refusal });
      // A sender that closed mid-command falls back to the active tab. Do not show a private refusal in a normal window, or the reverse.
      if (sender_gone && (active?.incognito === true) !== is_private) return answer({ ok: false, refusal });
      // The panel's line sits over a page with no content script, so its toast would fall back to a notification. The line shows the refusal as its note.
      // A failure with no message, such as a bundle load the page left behind, is no fault to show.
      if (message && !(request.from_panel && request.from_open_line && request.skip_repeat)) await deps.show_refusal(context.tab_id, refusal, context.frame_id);
      return answer({ ok: false, refusal });
    };
    // Over every step before the first runs, so a sequence never runs half.
    for (const [index, invocation] of request.invocations.entries()) {
      const over = over_repeat_limit(deps.get_command(invocation.id), invocation, request.may_prompt);
      if (over) return fail_at(index, over);
    }
    for (const [index, invocation] of request.invocations.entries()) {
      const outcome = await run_one(invocation, request, pages, prompted, index === 0 ? { now: first_now, started_ms: first_started_ms } : undefined).catch((error: unknown) => refuse(error instanceof Error ? error.message : String(error)));
      // The user left a waiting step: the rest of the sequence does not run, and nothing is repeated.
      if (outcome.ok && outcome.cancelled) {
        await record_step(request.invocations, { ...outcome, failed_step: index }, { is_private, from_addon: pages.from_addon, held_repeat, ...unrecorded });
        return answer({ ok: true, cancelled: true });
      }
      if (outcome.ok) continue;
      return fail_at(index, outcome.message);
    }
    // Before the reply, so a `.` typed next finds the slot written.
    await record_step(request.invocations, done, { is_private, from_addon: pages.from_addon, prompted: prompted.size > 0, skip_repeat, held_repeat });
    return { ok: true };
  }

  async function run_one(invocation: BoundInvocation, request: RouteRequest, pages: Pages, prompted: Set<BoundInvocation>, first: { now: Now; started_ms: number } | undefined): Promise<Outcome> {
    // Before the tab read, permission checks and validation, so a slow preflight shows in the time. Step 0 reuses the read `run` made, so its clock started there.
    const started_ms = first?.started_ms ?? performance.now();
    const { active, context, lost } = first?.now ?? (await read_now(request, false, pages));
    if (lost) return refuse(LOST);
    const command = deps.get_command(invocation.id);
    if (!command) return refuse(`unknown command "${invocation.id}"`);

    const missing_need = await first_unmet_need(command, context.tab_id, context.frame_id);
    if (missing_need) {
      // The stand-in acts on the tab for a command that has no page to run in (about: pages).
      const served = missing_need === NO_PAGE && command.id === "mode.insert" && context.tab_id !== undefined ? await stand_in(command.id, {}, context.tab_id, request) : undefined;
      return served ?? refuse(needs_message(command, missing_need, request));
    }

    const open = (args: Record<string, unknown>, param: string, prefill?: ContextSource) => {
      prompted.add(invocation);
      return open_line(command, args, param, context, active, pages, prefill);
    };
    // A count before a key that opens the line is dropped.
    const sources = await deps.get_enum_sources(command);
    if (invocation.prompt && request.may_prompt) {
      // The fixed args must be good. Only the prompted param may be left out.
      const fixed = check_args(command, invocation.args, sources);
      if (!fixed.ok && fixed.missing_param === undefined) return refuse(fixed.error);
      return open(invocation.args ?? {}, invocation.prompt.param, invocation.prompt.prefill);
    }

    const counted = apply_count(command, invocation);
    const checked = check_args(command, counted.args, sources);
    if (!checked.ok) {
      // A key that takes its number from the count (`50%`) was pressed with none.
      return refuse(typeof command.count === "object" && checked.missing_param === command.count.param ? "Type a number first" : checked.error);
    }

    const filled = await fill_context_sources(command.id, checked.args, context, active, request.may_prompt === true, request.walked_from, new Set(Object.keys(counted.args ?? {})));
    if (!filled.ok) {
      return filled.empty_selection_param === undefined || !request.may_prompt ? filled : open(counted.args ?? {}, filled.empty_selection_param, filled.prefill);
    }

    // A source passed the check above as a marker. Its text is checked now, by the same validator. An empty text keeps its marker, because an empty selection or clipboard is a runtime matter that the handler reports.
    const expanded = Object.fromEntries(Object.entries(filled.args).map(([name, value]) => [name, value === "" && is_context_source(checked.args[name]) ? checked.args[name] : value]));
    const rechecked = check_args(command, expanded, sources);
    if (!rechecked.ok) return refuse(rechecked.error);
    // The handler gets the rechecked args, with a kept marker back as its empty text.
    const final_args = Object.fromEntries(Object.entries(rechecked.args).map(([name, value]) => [name, is_context_source(value) ? filled.args[name] : value]));

    // The read finishes before the command starts, because the command moves the view.
    const left = await read_place_left(command, final_args, context, active);
    const from_source = Object.values(checked.args).some(is_context_source);
    const outcome = await run_command(command, final_args, counted.times, context, request, pages, from_source);
    // Only background commands are timed. A content command can wait on the user (hint mode, find, caret, visual), the registry cannot say which, and the wait would read as a slow command.
    // Not `debug.perf`, which would time itself into the numbers it reports. A refusal or a throw is not a round trip.
    if (command.runs_in === "background" && outcome.ok && command.id !== "debug.perf") deps.record_timing?.(command.id, performance.now() - started_ms);
    // A refused or cancelled command moved nothing.
    if (left && outcome.ok && !outcome.cancelled) await deps.record_jump(left.window_id, left.is_private, left.entry).catch(warn_and_go("deps.record_jump"));
    return outcome;
  }

  async function run_command(command: CommandDef, args: CheckedArgs, times: number, context: CommandContext, request: RouteRequest, pages: Pages, from_source: boolean): Promise<Outcome> {
    if (command.runs_in === "content") return run_in_content(command, args, times, context, request);
    const marked = (step_context: CommandContext): CommandContext => (from_source ? { ...step_context, from_source: true } : step_context);
    if (command.counts_itself) {
      const result = outcome_of_reply(await command.run!(marked(times > 1 ? { ...context, count: times } : context), args));
      return result.ok ? done : result;
    }
    for (let time = 0; time < times; time++) {
      const now = time === 0 ? { context, lost: false } : await read_now(request, false, pages);
      if (now.lost) return refuse(LOST);
      const result = outcome_of_reply(await command.run!(marked(now.context), args));
      if (!result.ok) return result;
      // A cancelled run ends its count. The runs before it are done, so the steps after it and the replay still see a done command.
      if (result.cancelled) return done;
    }
    return done;
  }

  // Where a command that moves the view starts. Only commands that say `jumps` pay for the read. A child frame's own offset has no entry in the list, so a command there records nothing.
  async function read_place_left(command: CommandDef, args: CheckedArgs, context: CommandContext, active: ActiveTab | undefined) {
    const moves_view = typeof command.jumps === "function" ? command.jumps(args) : command.jumps === true;
    if (!moves_view || !active?.url || active.window_id < 0 || (context.frame_id ?? 0) !== 0 || context.tab_id !== active.tab_id) return undefined;
    const entry = await read_place_in_time(deps.read_offset(active.tab_id), active.url);
    return entry && { window_id: active.window_id, is_private: active.incognito === true, entry };
  }

  // A replay step names its number, because the user did not type the step.
  const needs_message = (command: CommandDef, need: string, request: RouteRequest) => (request.macro_step === undefined ? `${command.label} needs ${need}` : `Macro stopped at step ${request.macro_step}: needs ${need}`);

  async function first_unmet_need(command: CommandDef, tab_id: number | undefined, frame_id = 0): Promise<string | undefined> {
    for (const need of command.needs ?? []) {
      if (need === "content") {
        if (tab_id === undefined || !(await deps.has_content_script(tab_id, frame_id))) return NO_PAGE;
      } else if (!(await deps.has_permission(need))) {
        return `the "${need}" permission`;
      }
    }
    return undefined;
  }

  const stand_in = (command_id: string, args: CheckedArgs, tab_id: number, request: RouteRequest) => refused_as(deps.run_without_page?.(command_id, args, tab_id, request.from_panel === true) ?? Promise.resolve(undefined), undefined);

  async function run_in_content(command: CommandDef, args: CheckedArgs, times: number, context: CommandContext, request: RouteRequest): Promise<Outcome> {
    const { tab_id, frame_id } = context;
    if (tab_id === undefined) return refuse(`${command.label} needs a tab`);
    // A command that counts itself gets one invocation with the whole count in its args, never a count beside it, so the content side cannot repeat it again.
    const invocations = command.counts_itself
      ? [{ id: command.id, args: times > 1 ? { ...args, count: times } : args, ...(command.bundle && { bundle: command.bundle }) }]
      : Array.from({ length: times }, () => ({ id: command.id, args, ...(command.bundle && { bundle: command.bundle }) }));
    // An item action and some sent keys ignore a held key's repeats, so for them a macro step is a press.
    const may_ignore_repeats = command.id === "page.item_action" || command.id === "page.send_key";
    // `repeat` makes a scroll instant. To Escape it means a held key, which ends nothing, so a macro would stay in the insert of its vim session.
    const repeat = may_ignore_repeats ? request.repeat : request.instant && command.id !== "mode.escape";
    try {
      return outcome_of_reply(await deps.send_to_tab(tab_id, { type: "run_in_content", invocations, ...(repeat && { repeat: true as const }) }, frame_id));
    } catch {
      if (await refused_as(request.lost_reply_is_done?.() ?? Promise.resolve(false), false)) return done;
      // The stand-in acts on the tab.
      const served = times === 1 && !is_surface_frame(frame_id) ? await stand_in(command.id, args, tab_id, request) : undefined;
      if (served !== undefined) return served;
      return refuse(needs_message(command, NO_PAGE, request));
    }
  }

  // Types the command into the command line and waits until the user submits or leaves it. A source that has nothing to give prefills empty, because the
  // user can still type the value.
  async function open_line(
    command: CommandDef,
    args: Record<string, unknown>,
    open_param: string,
    context: CommandContext,
    active: ActiveTab | undefined,
    pages: Pages,
    prefill?: ContextSource,
  ): Promise<Outcome> {
    const typed: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(args)) {
      typed[name] = is_context_source(value) ? await refused_as(read_chain(value, context, active), undefined) : value;
    }
    // The line opens when the key is pressed, because focus moves into the iframe and the selection with it.
    if (prefill) typed[open_param] = await refused_as(read_chain(prefill, context, active), undefined);
    const { tab_id, frame_id } = context;
    if (tab_id === undefined) return refuse(`${command.label} needs a tab`);
    // A reply lost after the line opened means the page went away, as when Enter opens a link in this tab. Navigation cancels the wait,
    // so the rest of the sequence does not run against a page that is still loading, and no refusal shows.
    const had_page = await deps.has_content_script(tab_id, frame_id ?? 0);
    try {
      return outcome_of_reply(await deps.open_cmdline(tab_id, frame_id ?? 0, prompt_text(command, typed, open_param, await deps.get_enum_sources(command)), pages.from_addon));
    } catch {
      return had_page ? cancelled : refuse(`${command.label} needs a page DesertFox runs on`);
    }
  }

  async function fill_context_sources(
    command_id: string,
    args: CheckedArgs,
    context: CommandContext,
    active: ActiveTab | undefined,
    may_prompt: boolean,
    walked_from: number | undefined,
    written_names: ReadonlySet<string>,
  ): Promise<{ ok: true; args: CheckedArgs } | { ok: false; message: string; empty_selection_param?: string; prefill?: ContextSource }> {
    const filled: CheckedArgs = {};
    for (const [name, declared] of Object.entries(args)) {
      if (!is_context_source(declared)) {
        filled[name] = declared;
        continue;
      }
      // A walk reads the panel's selection only for a source the binding wrote. A default that names the selection starts at its `then`
      // source instead, so a search key does not send text of another add-on's panel to a search engine.
      const walks_default = walked_from !== undefined && !written_names.has(name);
      const value: ContextSource = walks_default && declared.from === "selection" && declared.then !== undefined ? { from: declared.then } : declared;
      const source_frame = walks_default ? undefined : walked_from;
      const first = await read_source(value.from, context, active, source_frame);
      if (first === undefined && value.from === "selection" && (await deps.runs_with_empty(command_id, args, name, context))) {
        filled[name] = "";
        continue;
      }
      const text = first ?? (value.then === undefined ? undefined : await read_source(value.then, context, active, source_frame));
      // The page's query stands in for an empty selection. With someone to type, the line opens with it typed in, so the key never searches at once.
      if (first === undefined && text !== undefined && value.from === "selection" && may_prompt) {
        return { ok: false, message: `${name}: nothing selected`, empty_selection_param: name, prefill: { from: value.then! } };
      }
      if (text === undefined) {
        const message = `${name}: ${value.from} is not available here`;
        return value.from === "selection" ? { ok: false, message, empty_selection_param: name } : { ok: false, message };
      }
      filled[name] = text;
    }
    return { ok: true, args: filled };
  }

  // The first source with a value: `from`, else `then`.
  async function read_chain(source: ContextSource, context: CommandContext, active: ActiveTab | undefined) {
    return (await read_source(source.from, context, active)) ?? (source.then === undefined ? undefined : read_source(source.then, context, active));
  }

  async function read_source(source: ContextSourceName, context: CommandContext, active: ActiveTab | undefined, selection_frame = context.frame_id ?? 0) {
    if (source === "current_url") return active?.url;
    if (source === "clipboard") return deps.read_clipboard();
    if (source === "bookmark_title") return deps.bookmark_title(active?.url);
    if (source === "search_query") return deps.search_query(active?.url);
    const selection = context.tab_id === undefined ? undefined : await deps.ask_selection(context.tab_id, selection_frame);
    return selection === "" ? undefined : selection;
  }

  // A held key sends a repeat every few ms, faster than a tab switch settles. Each repeat reads the active tab, so overlapping runs all
  // read the same one. One chain per window makes a repeat start after the one before it finished. A press is no repeat and never waits.
  const repeat_chains = new Map<number | undefined, { tail: Promise<void>; pending: number }>();
  async function run(request: RouteRequest): Promise<RunResponse> {
    if (request.repeat !== true) return run_now(request);
    const sender = request.sender_tab_id === undefined ? undefined : await ignore_refusal(deps.get_tab(request.sender_tab_id));
    const window_id = request.window_id ?? (sender ?? (await deps.active_tab()))?.window_id;
    const chain = repeat_chains.get(window_id) ?? { tail: Promise.resolve(), pending: 0 };
    // One running and one waiting keeps the switches back to back. A deeper queue would keep switching after the key is let go.
    if (chain.pending >= MAX_PENDING_REPEATS) return { ok: true };
    repeat_chains.set(window_id, chain);
    chain.pending++;
    const result = chain.tail.then(() => run_now({ ...request, ...(window_id !== undefined && { window_id }) }));
    chain.tail = keep_chain(result).then(() => {
      if (--chain.pending === 0) repeat_chains.delete(window_id);
    });
    return result;
  }

  return { run };
}
