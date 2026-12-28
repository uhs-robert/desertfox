// The command line page, shown in an iframe by the `cmdline` bundle. It has its own matcher over the stored keymap,
// because the content script's keys cannot reach into the iframe. Enter parses the line with the shared grammar
// and hands the invocation to the host script, which runs it from the page's own frame.
// On a locked page the browser module shows it top-level in a panel instead (`panel_line`). It then has no host script, and stands in for one itself.

import { create_matcher, event_to_token } from "../shared/keys/index.ts";
import { COMPILED_KEYMAP_STORAGE_KEY, token_label } from "../shared/prefix_tree.ts";
import type { CompiledKeymap, TreeBranch, TreeLeaf, TreeNode } from "../shared/prefix_tree.ts";
import { check_args_shape } from "../shared/registry/check_shape.ts";
import { parse_command_line } from "../shared/registry/command_line.ts";
import type { CmdlineOpened, PanelCmdlineOpened, CompleteItemsAnswer, ContentToBackground, HeadingItem, RunResponse, TabModelMessage, TabModelRequest } from "../shared/messages/index.ts";
import { cleaned_find_text, find_direction_of, STRIP_FIND_MODE, SURFACE_LINE_PORT_NAME } from "../shared/find_line.ts";
import type { StripFindStep } from "../shared/find_line.ts";
import { TAB_MODEL_PORT_NAME } from "../shared/tab_model_port.ts";
import { RANK_PORT_NAME } from "../shared/rank_port.ts";
import type { RankPush } from "../shared/rank_port.ts";
import { create_live_source } from "../shared/completion/live.ts";
import { create_ranked_client } from "../shared/completion/ranked_client.ts";
import { create_model_client } from "../shared/completion/model_client.ts";
import type { ModelClient } from "../shared/completion/model_client.ts";
import { create_completer } from "../shared/completion/sources.ts";
import { edit_forwarded, run_steps, run_token, run_token_without_keymap } from "./key_input.ts";
import type { KeyOutcome, TokenMatcher, Waits } from "./key_input.ts";
import type { HostToPage, PageToHost } from "./protocol.ts";
import { unwrap, wrap } from "./protocol.ts";
import { create_list } from "./list.ts";
import { wheel_rows } from "./wheel.ts";
import type { Wheel_state } from "./wheel.ts";
import type { LiveKind, Peek } from "../shared/completion/live.ts";
import { DEFAULT_LIST_KIND, LIST_KIND_HEADS } from "./list_kind_heads.ts";
import { create_session, ROW_COMMANDS } from "./session.ts";
import { create_keys_loader } from "./keys_loader.ts";
import { create_finder_loader } from "./finder_loader.ts";
import { create_list_ops_loader } from "./list_ops_loader.ts";
import { create_setting_completion_loader } from "./setting_completion_loader.ts";
import { create_chunk_loader } from "./chunk_loader.ts";
import { VIM_CHUNK, VIM_TYPING_LABEL } from "./vim_types.ts";
import type { LineVim, VimChunkApi } from "./vim_types.ts";
import type { Effect, Session } from "./session.ts";
import { status_widgets } from "./status.ts";
import { create_word_lookup } from "../shared/completion/word_lookup.ts";
import { follow_theme, follow_ui_style_file, follow_user_css, THEME_STORAGE_KEY } from "../shared/theme/apply.ts";
import type { StoredTheme } from "../shared/theme/apply.ts";
import { resolve_placement } from "../shared/ui_style_placement.ts";
import type { Placement } from "../shared/ui_style_placement.ts";
import { refused_as } from "../shared/swallow.ts";

declare const browser: MessagingBrowser;

// The browser module's panel shows this page top-level.
const in_panel = window.parent === window;
const VIM_UNAVAILABLE = "Vim editing unavailable";

// Where the line opens, from the record that holds its look. Read once and before the look, so the page never draws in the wrong place and an
// open line keeps its place until it opens again, as it keeps its look. The panel over a locked page reads nothing: the background names the place the module used.
const placement_read: Promise<Placement> | undefined =
  in_panel
    ? undefined
    : refused_as(browser.storage.local.get(THEME_STORAGE_KEY), {}).then((stored: Record<string, unknown>) => {
        const theme = stored[THEME_STORAGE_KEY] as StoredTheme | undefined;
        return (document.body.dataset.placement = resolve_placement(theme?.cmdline_position, theme?.ui_style?.name));
      });

// Starts with the page, not after the round trips of `open_line`, and after the built-in styles, so the theme beats the hex defaults.
follow_ui_style_file("cmdline.css", false, follow_theme(".desertfox-cmdline"));
follow_user_css();

// The port from the host's `start`. Until it arrives there is nobody to tell.
let host_port: MessagePort | undefined;

// Only `ready` goes to the parent window, see `protocol.ts`. The panel line replaces this with its own stand-in.
let tell_host = (message: PageToHost) => host_port?.postMessage(wrap(message));
const say_ready = () => window.parent.postMessage(wrap<PageToHost>({ kind: "ready" }), "*");

const ask_background = <Answer>(message: ContentToBackground) => browser.runtime.sendMessage(message) as Promise<Answer>;

type Start = Extract<HostToPage, { kind: "start" }>;

// Drawn once: each widget is a snapshot of the moment the line opened. A search line shows none, because its note row carries the match count.
function show_status(area: HTMLElement, opened: CmdlineOpened, start: Start): void {
  if (start.search) return;
  const widgets = status_widgets(opened.statusbar_widgets, opened.status, start.scroll);
  area.replaceChildren(
    ...widgets.map((widget) => {
      const element = document.createElement("span");
      element.textContent = widget.text;
      if (widget.title !== undefined) element.title = widget.title;
      if (widget.state !== undefined) element.className = `desertfox-cmdline-status-${widget.state}`;
      return element;
    }),
  );
  area.hidden = widgets.length === 0;
}

// "caret" is the markup's own default. "colon" swaps the style class. Any other value is custom text in the caret style.
function show_prompt(prompt: HTMLElement, setting: string): void {
  if (setting === "colon") {
    prompt.textContent = ":";
    prompt.className += " desertfox-cmdline-prompt-colon";
  } else if (setting !== "caret") {
    prompt.textContent = setting;
  }
}

const FALLBACK_ROW_HEIGHT_PX = 24;

// Firefox drops the keys of a new page for its first 100 ms and 3 frames (dom.input_events.security.*).
const KEYS_REACH_PAGE_MS = 110;
const KEYS_REACH_PAGE_FRAMES = 4;

// How long a key that acts on the list waits for rows on their way before it runs anyway, so a lost answer never stalls the line.
const HOLD_LIMIT_MS = 1000;
// How often a page that the host asked to drain checks whether it lost the focus, about once a frame.
const FOCUS_POLL_MS = 16;
const KEYS_UNAVAILABLE = "keys unavailable";

// Page scripts can post a `start` too, to this frame or to a copy they embed. Only the background knows whether the
// ticket is live, so every `start` is tried and the first one it accepts wins.
async function open_line(start: Start, port: MessagePort): Promise<void> {
  const opened_from = typeof start.mode === "string" ? start.mode : "normal";
  const [stored, opened, placement] = await Promise.all([
    browser.storage.local.get(COMPILED_KEYMAP_STORAGE_KEY),
    ask_background<CmdlineOpened | undefined>({ type: "open_cmdline", ticket: start.ticket, mode: opened_from }),
    placement_read,
  ]);
  if (!opened || host_port) return;
  host_port = port;
  // The host moves the frame before the first `resize`, and the line shows once it says `placed`. The frame starts at the bottom, so the bottom sends nothing.
  // A search always stays at the bottom, so its matches scroll into the page above the line and never sit behind a card.
  if (start.search) document.body.dataset.placement = "bottom";
  else if (placement !== undefined && placement !== "bottom") tell_host({ kind: "placement", placement });
  start_line(start, opened, stored[COMPILED_KEYMAP_STORAGE_KEY] as CompiledKeymap | undefined, (on_message) => {
    port.onmessage = (event: MessageEvent) => {
      const message = unwrap<HostToPage>(event.data);
      if (message) on_message(message);
    };
  });
}

// The panel over a locked page: no host and no page under the line, so this page plays the host's part. It ends the line by closing its window, which closes the panel.
// The background answers only the panel it asked the browser module for, once. A find line (`find_forward`, `find_backward`) takes plain text, and Enter sends it as a `find.page_text` run for the tab the line opened over.
async function panel_line(): Promise<void> {
  // Keys typed before the line has its data land in the field, and the line starts with them.
  const input = document.querySelector<HTMLInputElement>("#line")!;
  input.focus();
  const [stored, opened] = await Promise.all([
    browser.storage.local.get(COMPILED_KEYMAP_STORAGE_KEY),
    refused_as(ask_background<PanelCmdlineOpened | undefined>({ type: "open_panel_cmdline" }), undefined),
  ]);
  if (!opened) return window.close();
  // The module sets the panel's box before the page loads, so the page is at its place already: it draws the style's look for that place and shows the line at once.
  document.body.dataset.placement = opened.place;
  document.body.dataset.placed = "";
  // The strip find line searches the tabs of the vertical strip. It is a forward search line.
  const strip_find = opened.mode === STRIP_FIND_MODE;
  const search = find_direction_of(opened.mode);
  // Each step reaches the module in the order it was typed: a text sent late would highlight for old text.
  let strip_steps: Promise<unknown> = Promise.resolve();
  const run_line = (invocation: { id: string; args?: Record<string, unknown> }) => ask_background({ type: "run", invocations: [invocation], mode: "normal", from_line: true });
  const strip_step = (step: StripFindStep, text: string) => (strip_steps = strip_steps.then(() => run_line({ id: "find.strip", args: { step, text: cleaned_find_text(text) } })));
  // A line for the keys of another add-on's panel. A find line searches that panel, and the port's end tells the panel that the line ended.
  const surface_step = (id: "cmdline.find_text" | "cmdline.find_end", args: Record<string, unknown>) => (strip_steps = strip_steps.then(() => ask_background({ type: "relay", to: "top", id, args })));
  // The background cuts the port when the surface gave up waiting for it, and then the line has nobody to search for or tell its end.
  if (opened.surface) browser.runtime.connect({ name: SURFACE_LINE_PORT_NAME }).onDisconnect.addListener(() => window.close());
  // Firefox sizes the panel to the page's height, so the page takes only the height of its line and list.
  for (const element of [document.documentElement, document.body]) element.style.height = "auto";
  let to_line: ((message: HostToPage) => void) | undefined;
  // The module holds the keys typed until this page gets keys itself. They run first, and a key that already reached the page waits behind them until `focused`.
  const take_keys = async () => {
    if (opened.holds_keys) {
      for (let frame = 0; frame < KEYS_REACH_PAGE_FRAMES || performance.now() + performance.timeOrigin - performance.timing.domLoading < KEYS_REACH_PAGE_MS; frame++) await new Promise(requestAnimationFrame);
      for (const token of (await refused_as(ask_background<string[]>({ type: "take_panel_keys" }), [])) ?? []) to_line?.({ kind: "token", token });
    }
    to_line?.({ kind: "focused" });
    // The module reads it as "the line takes keys", and from then on leaves Escape to the page.
    document.title = "1";
  };
  const close_window = () => window.close();
  tell_host = (message) => {
    if (message.kind === "opened") void take_keys();
    // The line closes whether or not the background heard it. Escape in the strip find clears the highlight first.
    else if (message.kind === "close") void (strip_find ? strip_step("end", "") : strip_steps).then(() => ask_background({ type: "close_panel_cmdline" })).then(close_window, close_window);
    else if (message.kind === "find_text" && strip_find) void strip_step("type", message.text);
    else if (message.kind === "find_text" && opened.surface) void surface_step("cmdline.find_text", { text: message.text });
    else if (message.kind === "submit") {
      void run_line(message.invocation);
      window.close();
    } else if (message.kind === "find_commit") {
      const text = cleaned_find_text(input.value);
      if (strip_find) void strip_step("commit", input.value).then(close_window, close_window);
      else if (opened.surface) void surface_step("cmdline.find_end", { keep: true }).then(() => ask_background({ type: "close_panel_cmdline" })).then(close_window, close_window);
      else {
        if (text !== "") void run_line({ id: "find.page_text", args: { text, direction: search } });
        window.close();
      }
    } else if (message.kind === "list_headings") {
      // The page has no code of its own here, so the background asks the browser module for the headings.
      void ask_background<CompleteItemsAnswer | undefined>({ type: "complete_items", kind: "headings" }).then((answer) => to_line?.({ kind: "headings", items: (answer?.items ?? []) as HeadingItem[] }));
    }
  };
  start_line({ kind: "start", ticket: "", text: opened.text + input.value, tokens: [], mode: opened.mode, ...(search && { search }) }, opened, stored[COMPILED_KEYMAP_STORAGE_KEY] as CompiledKeymap | undefined, (on_message) => {
    to_line = on_message;
  });
}

function start_line(start: Start, opened: CmdlineOpened, keymap: CompiledKeymap | undefined, listen: (on_message: (message: HostToPage) => void) => void): void {
  const input = document.querySelector<HTMLInputElement>("#line")!;
  const note = document.querySelector<HTMLElement>("#note")!;
  const panel = document.querySelector<HTMLElement>(".desertfox-cmdline")!;
  const opened_from = typeof start.mode === "string" ? start.mode : "normal";
  const lookup = create_word_lookup(opened.commands, opened.command_aliases);
  if (start.search) show_prompt(document.querySelector<HTMLElement>(".desertfox-cmdline-prompt")!, start.search === "forward" ? "/ " : "? ");
  else if (opened.prompt) show_prompt(document.querySelector<HTMLElement>(".desertfox-cmdline-prompt")!, opened.prompt);
  show_status(document.querySelector<HTMLElement>("#status")!, opened, start);
  const prompt = document.querySelector<HTMLElement>(".desertfox-cmdline-prompt")!;
  const line_prompt = prompt.textContent;
  const help_ids = new Set(opened.help_ids);
  const has_help = (id: string) => help_ids.has(id);
  const list = create_list(document.querySelector<HTMLElement>("#list")!, (id) => opened.keys[id] ?? "", has_help);
  // The stored keymap holds each list mode's own letters. The background sends the trees with the shared keys in.
  const keymap_with_lists = keymap && { ...keymap, modes: { ...keymap.modes, ...opened.list_modes } };
  const matcher: TokenMatcher | undefined = keymap_with_lists?.modes.cmdline ? create_matcher(keymap_with_lists) : undefined;
  const list_tree = keymap_with_lists?.modes[LIST_KIND_HEADS[DEFAULT_LIST_KIND].mode];
  const leaf_command = (node: TreeNode | undefined) => (node?.kind === "leaf" ? node.steps[0]?.invocation.id : undefined);
  // The keys of the shortest binding of a command, a sequence such as `g?` included.
  const binding_of = (branch: TreeBranch | undefined, id: string): string[] | undefined => {
    const entries = Object.entries(branch?.children ?? {});
    const direct = entries.find(([, node]) => leaf_command(node) === id);
    if (direct) return [direct[0]];
    for (const [token, node] of entries) {
      const rest = node.kind === "branch" ? binding_of(node, id) : undefined;
      if (rest) return [token, ...rest];
    }
    return undefined;
  };
  const keys_label = binding_of(list_tree, "list.keys")?.map(token_label).join("");
  // The headings are in the page, so the host script reads them and answers over the port.
  let headings_reply: ((items: HeadingItem[]) => void) | undefined;
  const ask_headings = () =>
    new Promise<CompleteItemsAnswer>((resolve) => {
      headings_reply = (items) => resolve({ items });
      tell_host({ kind: "list_headings" });
    });
  // The tab model port opens on the first tab read, and only here, after the ticket redeemed: the background admits only the frame that redeemed it.
  let model_port: browser.runtime.Port | undefined;
  let model: ModelClient | undefined;
  let model_lost = false;
  const connect_model = (): ModelClient => {
    const port = browser.runtime.connect({ name: TAB_MODEL_PORT_NAME });
    const client = create_model_client({
      line_window_id: opened.window_id,
      all_windows: opened.all_windows,
      request_resync: () => port.postMessage({ type: "resync" } satisfies TabModelRequest),
      on_change: () => sources_changed(),
    });
    port.onMessage.addListener((message) => client.receive(message as TabModelMessage));
    // The background closes the port when the opener check fails, before any snapshot. A list that has rows keeps them.
    port.onDisconnect.addListener(() => {
      model_lost = true;
      if (client.items() === undefined) session.set_message("could not read the tabs");
      sources_changed();
    });
    model_port = port;
    return client;
  };
  // Asks the background for bookmarks and the like only when a subject needs them, and only here, after the ticket redeemed.
  const live = create_live_source({
    ask: (kind) => (kind === "headings" ? ask_headings() : ask_background<CompleteItemsAnswer | undefined>({ type: "complete_items", kind })),
    tabs: () => (model ??= connect_model()).items() ?? (model_lost ? [] : undefined),
    groups: () => (model ??= connect_model()).group_items() ?? (model_lost ? [] : undefined),
    all_tabs: () => (model ??= connect_model()).all_items() ?? (model_lost ? [] : undefined),
    on_ready: () => sources_changed(),
  });
  // The rank port opens on the first ranked list, after the ticket redeemed, as the tab model port does.
  let rank_port: browser.runtime.Port | undefined;
  const ranked = create_ranked_client({
    send: (request) => {
      if (!rank_port) {
        rank_port = browser.runtime.connect({ name: RANK_PORT_NAME });
        rank_port.onMessage.addListener((message) => ranked.receive(message as RankPush));
        // The background closes the port when the opener check fails. The ranked lists then list nothing.
        rank_port.onDisconnect.addListener(() => {
          ranked.end();
          sources_changed();
        });
      }
      rank_port.postMessage(request);
    },
    on_ready: () => sources_changed(),
  });
  // The keys panel above the list: `?` and a held prefix. Its chunk loads on first use. It draws no row, so the tab rows are never rebuilt for it.
  const keys = create_keys_loader(
    document,
    { host_: document.querySelector<HTMLElement>("#keys")!, opened_: opened, mode_name_: () => session.get_list_mode(), keymap_: keymap, close_key_: keys_label, resized_: () => fit_frame() },
    // A load that fails says so. A later one that works drops that note. Only the note is redrawn, because render rebuilds the tab rows.
    (loaded) => {
      if (!loaded) return show_message(KEYS_UNAVAILABLE);
      if (session.get_message() === KEYS_UNAVAILABLE) (session.set_message(undefined), draw_note());
    },
  );
  // The setting rows load on the first `set`, `toggle` or `unset` completion. Until they land, that completion is loading.
  const setting_rows = create_setting_completion_loader(document, () => sources_changed());
  // The finder's ranking loads on the first `,,` completion. Until it lands, that completion is loading.
  const finder_rows = create_finder_loader(document, () => sources_changed());
  // The list operations load when list mode starts. A list key pressed meanwhile waits for them. A failed load stays failed for the line, so the keys say they are unavailable.
  const list_ops = create_list_ops_loader(document, () => sources_changed());
  // Vim mode of the line. Its chunk loads with the line when Escape enters the mode, else on the first `vim.enter`. The panel over a locked page has it when the module keeps Firefox from closing the panel on Escape (`no_vim` turns off `vim_on_escape` in its answer).
  const replay = () => replay_held(waits);
  const vim_chunk = create_chunk_loader<VimChunkApi>(document, VIM_CHUNK, () => {
    replay();
    // The replay tells a waiting key of the failure. With none waiting, the line tells it here, so Escape and the label promise no mode.
    if (vim_on && !read_vim().ready) vim_unavailable([]);
  });
  const read_vim = () => vim_chunk.read("");
  let vim: LineVim | undefined;
  // Whether Escape enters vim mode and the label shows. On for the rest of the line once vim mode ran, whatever the setting says. Off once the chunk could not start it, so Escape closes the line again.
  let vim_on = !!matcher && !!opened.vim_on_escape;
  const close_sources = () => {
    list_ops.close();
    vim_chunk.close();
    setting_rows.close();
    finder_rows.close();
    keys.close_();
    live.close();
    ranked.end();
    model_port?.disconnect();
    rank_port?.disconnect();
  };
  // True while the runs of a kind that reads its rows again are on their way, until the re-read lands. The list still holds the rows being deleted, so the session ignores those verb keys and changes nothing. The tab model patches at once, and its keys stay free.
  let verb_running = false;
  // The tab model holds the tabs and the groups, so only the fetched kinds come from the live source.
  // One cast on the function: the return type follows the kind, which a plain arrow cannot say.
  const peek_sources = ((kind: LiveKind) => (kind === "tabs" ? model?.items(true) : kind === "groups" ? model?.group_items() : live.peek(kind))) as Peek;
  const session: Session = create_session({
    search: start.search !== undefined,
    history: start.search ? [] : opened.history,
    parse: (text) => parse_command_line(lookup, text, opened.sources),
    has_help,
    keys_key: keys_label,
    command_id_of: (word) => lookup.find(word)?.id,
    has_param: (command_id, name) => lookup.find(command_id)?.params?.some((param) => param.name === name) === true,
    peek: peek_sources,
    busy: () => verb_running,
    list_chunk: () => list_ops.read("list"),
    vim_escape_: () => vim_on,
    containers: opened.container_stores,
    complete: start.search ? undefined : create_completer(lookup, opened.commands, opened.command_aliases, opened.sources, opened_from, live, opened.theme_names, ranked, opened.font_names, opened.current_cookie_store_id === undefined ? undefined : opened.container_stores.find((store) => store.cookie_store_id === opened.current_cookie_store_id)?.name, setting_rows.read, finder_rows.read),
    // Only a missing value is caught here. The router still checks everything else when it runs the command.
    precheck: (invocation) => {
      const command = lookup.find(invocation.id);
      const checked = command && check_args_shape(command, invocation.args, opened.sources);
      return checked && !checked.ok && checked.missing_param !== undefined ? checked.error : undefined;
    },
  });

  let was_in_list_mode = false;
  let wheel_rows_drawn: unknown;
  let told_height = 0;
  let told_text = "";
  // The host holds the frame at the height the panel needs, so the list and the keys panel grow upward and the line stays put.
  const fit_frame = () => {
    if (panel.offsetHeight !== told_height) tell_host({ kind: "resize", height: (told_height = panel.offsetHeight) });
  };
  const show_message = (message: string) => {
    session.set_message(message);
    render();
  };
  const draw_note = () => {
    const message = session.get_message();
    // The error colour is for errors only. Without one the note shows the usage or "no match".
    const shown = message ?? session.get_hint() ?? "";
    note.textContent = shown;
    note.hidden = shown === "";
    document.body.classList.toggle("desertfox-cmdline-error", message !== undefined);
  };

  const render = () => {
    // The search runs in the host's frame, so it needs each edit as it happens.
    if (start.search && session.get_text() !== told_text) tell_host({ kind: "find_text", text: (told_text = session.get_text()) });
    const replaced = input.value !== session.get_text();
    if (replaced) {
      input.value = session.get_text();
      input.setSelectionRange(session.get_caret(), session.get_caret());
    }
    prompt.textContent = session.get_prompt() ?? line_prompt;
    const in_list_mode = session.in_list_mode();
    document.body.classList.toggle("desertfox-cmdline-list", in_list_mode);
    // Back from list mode the caret was off, so it goes to the end of the text.
    if (was_in_list_mode && !in_list_mode) {
      input.setSelectionRange(input.value.length, input.value.length);
    }
    if (!in_list_mode) keys.close_();
    was_in_list_mode = in_list_mode;
    draw_note();
    // A new ranking starts at the top, so leftover wheel pixels belong to the old one.
    if (session.get_rows() !== wheel_rows_drawn) wheel.remainder_px = 0;
    wheel_rows_drawn = session.get_rows();
    list.render(session.get_rows(), session.get_selected(), session.get_hint() === "loading", session.get_marks());
    const line_label = vim?.drawn_(replaced) ?? VIM_TYPING_LABEL;
    document.querySelector("#vim")!.textContent = !vim_on ? "" : session.list_stage() < 2 ? line_label : in_list_mode ? "LIST" : "INSERT";
    fit_frame();
  };

  // Keys typed here before `focused` wait behind the ones the host forwarded, which may still be on the port.
  // Without this, an Enter typed here can run before the last forwarded characters land.
  let typed_before_focused: string[] | undefined = [];
  // Set once the line ended. Keys that still reach this page wait here for the host's `drain`, which replays them in its frame.
  let late_keys: string[] | undefined;
  // A key that acts on the list while its rows are on their way waits here with every key after it, and they run in order once the rows land (`replay_held`).
  // The waiting key's own steps go first. All of them run anyway `HOLD_LIMIT_MS` after the first one waited.
  let held: ({ steps: Extract<KeyOutcome, { kind: "hold" }>["steps"] } | { token: string })[] = [];
  let hold_timer: ReturnType<typeof setTimeout> | undefined;
  const stop_hold_timer = () => {
    clearTimeout(hold_timer);
    hold_timer = undefined;
  };
  const node_now = (token: string) => keymap_with_lists?.modes[session.get_mode()]?.children[token];
  // The steps a held key waits on, or every step of the binding a key queued behind it has in the mode the line is in now.
  const steps_of = (entry: (typeof held)[number]) => {
    if ("steps" in entry) return entry.steps;
    const bound = node_now(entry.token);
    return bound?.kind === "leaf" ? bound.steps.map((step) => step.invocation) : [];
  };
  const starts_vim = (entry: (typeof held)[number]) => steps_of(entry).some((step) => enters_vim(step.id));
  // Set while `replay_held` runs. A key replayed from the queue runs in the user's order, so it never drops the keys behind it.
  let replaying = false;
  // The keys held for list mode: every key held while list mode lasts, for the chunk or for rows, and the keys behind a Tab that waits for rows to enter it.
  // A key or a close that runs ahead of them and ends or hides that list drops them, so they neither replay on the line nor reach the page as late keys.
  // A key that submits stays, and so does a typed key: they run the line's text as typed and need no list.
  // Out of list mode, a held key that waits for rows (Alt+Down, a Tab that cycles, history) drops too, or the rows would later cycle or reshow a list that was hidden.
  const drop_keys_held_for_list = (in_list: boolean) => {
    const into_list_at = held.findIndex((entry) => steps_of(entry).some((step) => step.args?.into_list === true));
    const from = in_list ? 0 : into_list_at < 0 ? held.length : into_list_at;
    const only_submits = (entry: (typeof held)[number]) => steps_of(entry).length > 0 && steps_of(entry).every((step) => step.id === "cmdline.submit");
    const wants_rows = (entry: (typeof held)[number]) => steps_of(entry).some((step) => ROW_COMMANDS.has(step.id)) && !only_submits(entry);
    held = [...held.slice(0, from).filter((entry) => in_list || !wants_rows(entry)), ...held.slice(from).filter((entry) => !in_list && "token" in entry && only_submits(entry))];
    if (held.length === 0) stop_hold_timer();
  };
  // Runs a key or an edit that does not wait in `held`, and drops the keys held for list mode when it ends or hides the list.
  const ahead_of_held = <T>(act: () => T): T => {
    const in_list_before = session.in_list_mode();
    const stage_before = session.list_stage();
    const result = act();
    if (!replaying && session.list_stage() < stage_before) drop_keys_held_for_list(in_list_before);
    return result;
  };
  // Keys still waiting for `focused`, and keys held for rows, came after the key that ended the line, so they are late too.
  const take_late_keys = () => {
    if (!replaying) {
      // Keys meant for vim mode are no keys of the page, where `x` closes a tab. They end with the line.
      const for_vim_at = vim?.waits_(true) ? 0 : held.findIndex(starts_vim);
      if (for_vim_at >= 0) held.length = for_vim_at;
      drop_keys_held_for_list(session.in_list_mode());
    }
    if (!late_keys) {
      late_keys = [...(typed_before_focused ?? []), ...held.flatMap((entry) => ("token" in entry ? [entry.token] : []))];
      held = [];
      stop_hold_timer();
    }
    typed_before_focused = undefined;
    return late_keys;
  };
  const end_line = (message: PageToHost) => {
    take_late_keys();
    tell_host(message);
  };

  // The help opens in a new tab, which takes the focus, so the line on this tab closes.
  const show_help = (command_id: string) => {
    void ask_background({ type: "open_help", command_id });
    close_sources();
    end_line({ kind: "close" });
  };

  // How long after an accepted drop the highlight still waits for the patch that shows it.
  const MOVE_PATCH_WAIT_MS = 2000;

  // The line stays open, and the rows change only when the model's patch arrives. `skip_repeat` keeps `.` and a macro from replaying ids the user no longer sees.
  // The answer of a line that ended meanwhile is dropped: there is no note to show it in.
  const run_verb = (effect: Extract<Effect, { kind: "run_verb" }>) => {
    const settled = (note: string | undefined) => {
      if (late_keys) return;
      if (note !== undefined) session.set_message(note);
      render();
    };
    // A drop that is refused, or that changes no order, never gets the patch its highlight waits for.
    const pending_move = effect.move;
    if (effect.stale_after_verb !== undefined) verb_running = true;
    // A kind whose rows the line fetched once reads them again, so the deleted ones leave the list.
    const refresh_rows = () => live.refresh(effect.stale_after_verb ?? []);
    // One run message at a time and each answers alone, so a refused row never stops the rows after it.
    const run_all = async () => {
      const refusals: string[] = [];
      let done = 0;
      for (const invocation of effect.invocations) {
        const lost = { ok: false as const, refusal: { id: invocation.id, message: `could not change the ${effect.kind_name} rows` } };
        const answer = await refused_as(ask_background<RunResponse | undefined>({ type: "run", invocations: [invocation], mode: "normal", from_line: true, skip_repeat: true }), lost);
        if (answer === undefined || answer.ok) done++;
        else refusals.push(answer.refusal.message);
      }
      return { done, refusals };
    };
    // The guard stays on until the re-read lands, because until then the list still holds the rows that were deleted.
    void run_all()
      .then(async ({ done, refusals }) => {
        if (!late_keys) await refresh_rows();
        if (refusals.length > 0 && done === 0) session.cancel_move(pending_move);
        else if (pending_move) setTimeout(() => session.cancel_move(pending_move), MOVE_PATCH_WAIT_MS);
        const first = refusals[0];
        settled(first === undefined ? undefined : done === 0 ? first : `${done} done, ${refusals.length} refused: ${first}`);
      })
      .finally(() => void (verb_running = false));
  };

  // `behind` are the keys typed for a mode that did not start. Only their text goes into the line: a key with a meaning of its own, such as Enter, would act on a half-edited text.
  const vim_unavailable = (behind: typeof held) => {
    vim_on = false;
    // The entry that waited for the chunk has steps, so only the keys queued behind it can be text.
    for (const entry of behind) if (!steps_of(entry)[0]) type_text((entry as { token: string }).token);
    show_message(VIM_UNAVAILABLE);
  };
  const start_vim = () => {
    if (!enters_vim("vim.enter")) return show_message(opened.no_vim ?? VIM_UNAVAILABLE);
    const chunk = read_vim();
    if (chunk.ready) {
      vim ??= chunk.api.create_line_vim({ input_: input, session_: session, matcher_: matcher!, keymap_: keymap_with_lists!, render_: () => void (late_keys ?? render()), replay_: replay });
      vim_on = true;
      return vim.start_();
    }
    vim_unavailable(held.splice(0));
  };

  const carry_out = (effect: Effect) => {
    if (effect.kind === "close") {
      close_sources();
      end_line({ kind: "close" });
    }
    else if (effect.kind === "find_commit") end_line({ kind: "find_commit" });
    else if (effect.kind === "vim") start_vim();
    else if (effect.kind === "help") show_help(effect.command_id);
    else if (effect.kind === "run_verb") run_verb(effect);
    // No render: the rows stay as they are while the panel opens. The key that completed the binding, whatever its alias or length, closes an open panel.
    else if (effect.kind === "keys") keys.is_open_() ? keys.close_() : keys.show_all_();
    else if (effect.kind === "submit") {
      close_sources();
      void ask_background({ type: "record_cmdline", text: effect.text });
      end_line({ kind: "submit", invocation: effect.invocation });
    } else render();
  };

  // Whether a command starts vim mode. In list mode and its value prompt only Escape does. The session gives Escape's own steps for the prompt, a range and the marks the first turn, and the keys panel here takes Escape before the session sees it.
  const enters_vim = (command_id: string | undefined) => (command_id === "vim.enter" ? !opened.no_vim && session.list_stage() < 2 : command_id === "mode.escape" && vim_on && !keys.is_open_());
  // The key that enters vim mode waits for the chunk as a list key waits for its own. Reading starts the load.
  const waits: Waits = (command_id, args) => (enters_vim(command_id) ? (read_vim() as { failed?: boolean }).failed === false : session.waits_for_rows(command_id, args));
  // While that key waits, every later key waits behind it: each one means something else once the mode is on.
  const vim_starting = () => held[0] && starts_vim(held[0]);
  let held_again = false;
  // The waiting steps go to the front: during a replay the keys after them are still queued.
  const hold = (steps: Extract<KeyOutcome, { kind: "hold" }>["steps"]) => {
    held.unshift({ steps });
    held_again = true;
    hold_timer ??= setTimeout(() => replay_held(undefined), HOLD_LIMIT_MS);
    render();
  };
  const settle = (outcome: KeyOutcome): boolean => {
    if (outcome.kind === "hold") hold(outcome.steps);
    // In list mode a half-typed key waits for its panel and draws no row. In typing mode it only redraws.
    else if (outcome.kind === "pending") {
      if (session.in_list_mode()) keys.follow_prefix_(outcome.typed.length > 0 ? outcome.typed : undefined);
      else render();
    }
    else if (outcome.kind === "effect") carry_out(outcome.effect);
    return outcome.kind !== "unbound";
  };
  // `wait` is undefined once the time limit passed: then every held key runs. A key that still waits stops the replay where it is.
  const replay_held = (wait: Waits) => {
    replaying = true;
    try {
      while (held.length > 0 && !late_keys && !vim?.waits_(false)) {
        held_again = false;
        const entry = held.shift()!;
        if ("token" in entry) type_token(entry.token, wait);
        else settle(run_steps(session, entry.steps, wait));
        if (held_again) return;
      }
    } finally {
      replaying = false;
    }
    stop_hold_timer();
  };
  const sources_changed = () => {
    session.source_ready();
    render();
    replay();
  };

  // Returns true when the keymap took the token, or the line has ended and keeps it for the host, or it waits behind a held key.
  const press = (token: string): boolean => {
    if (late_keys) {
      late_keys.push(token);
      return true;
    }
    // The one-shot normal prefix closes the line and drops its text, and the keys held for rows too, which came before it. It goes back to the page ahead of the keys after it, and the page's key flow runs them on the tab.
    if ((keymap?.modes.browser?.children[token] as TreeLeaf | undefined)?.any_mode) {
      held = [];
      close_sources();
      end_line({ kind: "close" });
      late_keys!.unshift(token);
      return true;
    }
    const into_vim = starts_vim({ token });
    // It cancels the list keys held before it, as Escape does without vim mode, and waits behind the rest: a letter typed before it is text.
    if (into_vim && !vim_starting()) drop_keys_held_for_list(session.in_list_mode());
    if (vim?.waits_(!!held[0]) || (held[0] && (into_vim || vim_starting() || waits_behind_held(token)))) {
      held.push({ token });
      return true;
    }
    return ahead_of_held(() => press_now(token, waits));
  };
  // Behind a held key, a key the line types and a key bound to a row command wait too, so the text and the rows they act on stay in order.
  // Any other key acts at once: a bound key such as Ctrl+U runs, and the browser keeps its own keys (paste, select all, Shift with an arrow), which a replay cannot do.
  const waits_behind_held = (token: string): boolean => {
    const bound = matcher && node_now(token);
    if (bound) return bound.kind === "leaf" && bound.steps.some((step) => ROW_COMMANDS.has(step.invocation.id));
    return token === "<Enter>" || edit_forwarded({ text: "", start: 0, end: 0 }, token) !== undefined;
  };
  const press_now = (token: string, wait: Waits): boolean => {
    // An arrow key or a click moves the caret with no input event, so the list would rank the old word.
    if (input.value === session.get_text()) session.set_caret(vim?.caret_() ?? input.selectionStart ?? input.value.length);
    // The full panel takes Escape before any binding, so closing it clears no selection. A prefix panel does not: Escape ends the prefix as in normal mode.
    if (keys.is_open_() && leaf_command(list_tree?.children[token]) === "mode.escape") {
      matcher?.reset();
      keys.close_();
      return true;
    }
    // Ctrl+C is the copy key: with text selected the browser gets it, wherever it is bound to close the line.
    if (token === "<C-c>" && input.selectionStart !== input.selectionEnd && leaf_command(node_now(token)) === "cmdline.close") return false;
    // Backspace only dismisses a panel. In list mode it would otherwise reach the input and re-rank the rows.
    if (token === "<Backspace>" && session.in_list_mode() && keys.is_shown_()) {
      matcher?.reset();
      keys.close_();
      return true;
    }
    if (vim?.press_(token, (steps) => void settle(run_steps(session, steps, wait)))) return true;
    const outcome = matcher ? run_token(matcher, session, token, wait) : run_token_without_keymap(session, token, wait);
    if (outcome.kind !== "pending") keys.follow_prefix_(undefined);
    // In list mode a letter that no key binds does nothing, so it never types.
    if (outcome.kind === "unbound" && session.in_list_mode() && [...token].length === 1) return true;
    return settle(outcome);
  };

  // A key that reached the host script, not this page, so the line types it here.
  const press_forwarded = (token: string) => {
    if (!press(token)) type_text(token);
  };
  // A key that waited behind a held one: the line types it here too, as its keydown was cancelled.
  const type_token = (token: string, wait: Waits) => {
    if (!press_now(token, wait)) type_text(token);
  };
  const type_text = (token: string) => {
    if (vim?.type_key_(token)) return;
    const end_of_text = input.value.length;
    const edited = edit_forwarded({ text: input.value, start: input.selectionStart ?? end_of_text, end: input.selectionEnd ?? end_of_text }, token);
    if (!edited) return;
    input.value = edited.text;
    input.setSelectionRange(edited.caret, edited.caret);
    session.edit(input.value, edited.caret);
    render();
  };

  // On the document, not the input: while focus moves into the frame, a key can land before the input has it.
  document.addEventListener("keydown", (event) => {
    const token = event.isTrusted && !event.isComposing ? event_to_token(event) : null;
    const waiting = late_keys ?? typed_before_focused;
    if (waiting) {
      if (token !== null) waiting.push(token);
      event.preventDefault();
    } else if (token !== null && press(token)) event.preventDefault();
  });
  // Non-passive, so the page behind the list never scrolls while the pointer is over it.
  const list_element = document.querySelector<HTMLElement>("#list")!;
  const wheel: Wheel_state = { remainder_px: 0 };
  list_element.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const row_height_px = (list_element.firstElementChild as HTMLElement | null)?.offsetHeight || FALLBACK_ROW_HEIGHT_PX;
      const rows = wheel_rows(wheel, event.deltaY, event.deltaMode, row_height_px);
      if (rows !== 0) list.scroll(rows);
    },
    { passive: false },
  );
  // A press on a row must not take the focus from the input, which would lose the caret.
  list_element.addEventListener("mousedown", (event) => event.preventDefault());
  list_element.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    const help_id = target?.closest<HTMLElement>(".desertfox-cmdline-link")?.dataset.help;
    if (help_id !== undefined) return show_help(help_id);
    const index = target?.closest<HTMLElement>("[data-index]")?.dataset.index;
    if (index === undefined) return;
    session.pick(Number(index));
    render();
  });
  // A paste or a drop edits the text after `press` returned, or with no key at all, so it can end list mode ahead of the held keys too.
  input.addEventListener("input", () => {
    ahead_of_held(() => session.edit(input.value, input.selectionStart ?? input.value.length));
    render();
  });

  listen((message) => {
    if (message?.kind === "token") press_forwarded(message.token);
    else if (message?.kind === "check") tell_host({ kind: "here" });
    else if (message?.kind === "refocus") input.focus();
    else if (message?.kind === "placed") document.body.dataset.placed = "";
    else if (message?.kind === "headings") {
      headings_reply?.(message.items);
      headings_reply = undefined;
    } else if (message?.kind === "find_status") {
      session.set_status(message.text);
      render();
    }
    else if (message?.kind === "drain") {
      // Firefox sends this page its keys and its loss of focus in order. Every key that left for this page before the
      // focus moved has arrived by the blur, so the answer waits for it.
      // A frame of another site that takes the focus with `window.focus()` sends this page no blur: only `hasFocus()`
      // turns false, so the page checks that too. Without it the host waits out its whole hand-back timeout.
      const late = take_late_keys();
      const answer = () => tell_host({ kind: "drained", tokens: late });
      if (document.hasFocus()) {
        let focus_poll: ReturnType<typeof setInterval> | undefined;
        const answer_once = () => {
          if (!focus_poll) return;
          clearInterval(focus_poll);
          focus_poll = undefined;
          answer();
        };
        focus_poll = setInterval(() => document.hasFocus() || answer_once(), FOCUS_POLL_MS);
        window.addEventListener("blur", answer_once, { once: true });
      } else answer();
    }
    else if (message?.kind === "focused" && typed_before_focused) {
      // Again now that the frame has focus. The first call ran while the host still held it.
      input.focus();
      const waiting = typed_before_focused;
      typed_before_focused = undefined;
      for (const token of waiting) press_forwarded(token);
    }
  });
  session.open(start.text);
  render();
  input.focus();
  for (const token of start.tokens) press_forwarded(token);
  tell_host({ kind: "opened" });
  if (vim_on) read_vim();
}

if (in_panel) void panel_line();
else {
  window.addEventListener("message", (event) => {
    const message = unwrap<HostToPage>(event.data);
    const port = event.ports[0];
    if (!host_port && message?.kind === "start" && port) void open_line(message, port);
  });
  // No autofocus anywhere: the frame would take the keys before the host has handed over the ones it kept, and the start message would wipe them.
  say_ready();
}
