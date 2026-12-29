import type { Frame, Handlers } from "./message_table.ts";
import { frame_of } from "./message_table.ts";
import type { ContentRequests, MessagingBrowser } from "../shared/messages/map.ts";
import type { FocusedFrameMode, FocusPage } from "../shared/messages/tab.ts";
import type { ModeChanged } from "../shared/messages/content.ts";
import { best_effort, ignore_refusal, refused_as, warn_and_go } from "../shared/swallow.ts";
import { register_kind } from "../shared/register_names.ts";
import { effective_settings } from "../shared/config.ts";
import { relay_plan } from "../shared/relay.ts";
import { registry } from "../shared/registry/builtin.ts";
import { bundle_loader, container_names, container_stores, image_deps, read_disabled, send_to_tab } from "./browser_deps.ts";
import { capture_picked_in_browser, is_picked_capture } from "./capture_browser.ts";
import { open_picked_menu } from "./context_menu_pick.ts";
import type { ContextMenuPickDeps } from "./context_menu_pick.ts";
import { run_image_action } from "./image_actions.ts";
import { hint_selectors_reply, join_mode, media_quality_reply, read_keymap_reply, rule_addresses_of, sender_at } from "./page_keymap.ts";
import { strip_patterns_for } from "./strip_patterns.ts";
import { requirement_lookup, site_engine_for, with_site_engines } from "./availability.ts";
import { list_keys } from "./list_keys.ts";
import { is_scan_request } from "./find_scan.ts";
import { answer_register_request, browser_register_store } from "./register_store.ts";
import { is_surface_frame, own_keys_of, place_of, surface_kind_of_sender, surface_of_frame } from "./surfaces.ts";
import { CHAT_PAGE_KEYS, chat_leaf_in_place } from "../shared/key_sets.ts";
import type { TreeLeaf } from "../shared/prefix_tree.ts";
import type { BoundInvocation } from "../shared/invocation.ts";
import { panel_text_origin, text_origin_of } from "./text_origin.ts";
import { answer_mark_request, answer_mark_step, browser_mark_store } from "./mark_store.ts";
import { browser_quickmark_store } from "./quickmark_store.ts";
import { browser_workspaces } from "./workspace_browser.ts";
import { answer_repeat_preview } from "./repeat_memory.ts";
import { create_step_recorder, page_outcome, page_steps } from "./record_step.ts";
import { browser_macro_recorder } from "./macro_recorder.ts";
import { reply_after_hold } from "./hold_on_arrival.ts";
import { rule_for_report } from "./media_quality.ts";
import { quality_reports } from "./quality_levels.ts";
import { ext_of_request } from "./external_editor.ts";
import { hand_back_parked_frame, is_cross_origin } from "./tab_modes.ts";
import { accept_hint_timing } from "./timing_log.ts";
import { browser_timing_log } from "./timing_browser.ts";
import type { CmdlinePanel } from "./cmdline_panel.ts";
import type { LoadSender } from "./bundle_loader.ts";
import type { create_browser_module } from "./browser_module.ts";
import type { create_tab_modes } from "./tab_modes.ts";
import type { create_tab_insert } from "./tab_insert.ts";
import type { create_tab_item } from "./tab_item.ts";
import type { create_media_discovery, create_tab_media } from "./tab_media.ts";
import type { start_bridge } from "./bridge_browser.ts";
import type { create_macro_replay } from "./macro_replay.ts";
import type { create_hint_frames } from "./hint_frames.ts";
import type { create_find_scan } from "./find_scan.ts";
import type { create_external_editor, make_editor_ext_for } from "./external_editor.ts";
import type { create_jump_step } from "./jump_step.ts";
import type { create_jump_leave } from "./jump_leave.ts";
import type { create_global_mark_jump } from "./global_mark_jump.ts";
import type { create_cmdline_service } from "./cmdline_service.ts";
import type { create_complete_items } from "./complete_items.ts";
import type { create_inspect_relay } from "./inspect_relay.ts";
import type { create_open_help } from "./open_help.ts";
import type { create_repeat_memory } from "./repeat_memory.ts";
import type { create_frame_cue } from "./frame_cue.ts";
import type { create_router } from "./router.ts";
import type { create_media_quality } from "./media_quality.ts";
import type { make_router_deps } from "./browser_deps.ts";
import type { get_config, get_search_engine_names, snippets } from "./config_main.ts";

declare const browser: MessagingBrowser;

// The services main.ts builds. The handlers below only route to them.
export type ContentDeps = {
  get_config: typeof get_config;
  get_search_engine_names: typeof get_search_engine_names;
  snippets: typeof snippets;
  is_own_page: (sender: browser.runtime.MessageSender) => boolean;
  tab_modes: ReturnType<typeof create_tab_modes>;
  tab_insert: ReturnType<typeof create_tab_insert>;
  tab_item: ReturnType<typeof create_tab_item>;
  media_discovery: ReturnType<typeof create_media_discovery>;
  tab_media: ReturnType<typeof create_tab_media>;
  bridge: ReturnType<typeof start_bridge>;
  macro_replay: ReturnType<typeof create_macro_replay>;
  hint_frames: ReturnType<typeof create_hint_frames>;
  find_scan: ReturnType<typeof create_find_scan>;
  external_editor: ReturnType<typeof create_external_editor>;
  editor_ext_for: ReturnType<typeof make_editor_ext_for>;
  jump_step: ReturnType<typeof create_jump_step>;
  jump_leave: ReturnType<typeof create_jump_leave>;
  global_mark_jump: ReturnType<typeof create_global_mark_jump>;
  cmdline: ReturnType<typeof create_cmdline_service>;
  complete_items: ReturnType<typeof create_complete_items>;
  inspect_relay: ReturnType<typeof create_inspect_relay>;
  open_help: ReturnType<typeof create_open_help>;
  repeat_memory: ReturnType<typeof create_repeat_memory>;
  frame_cue: ReturnType<typeof create_frame_cue>;
  router: ReturnType<typeof create_router>;
  router_deps: ReturnType<typeof make_router_deps>;
  media_quality: ReturnType<typeof create_media_quality>;
  browser_module: Pick<ReturnType<typeof create_browser_module>, "bar_report" | "bar_active" | "bar_focus" | "surface_report">;
  is_locked_tab: (tab_id: number) => Promise<boolean>;
  context_menu_pick: ContextMenuPickDeps;
  cmdline_panel: Pick<CmdlinePanel, "opened" | "take_keys" | "asker_of" | "closed" | "open_for_surface" | "line_step">;
};

// The caret of a field where vim mode draws its own (`field_caret`). Only the focused field has it, so a field the mode left keeps its caret even before the sheet is removed.
const HIDDEN_FIELD_CARET_CSS = "input:is([type=email i], [type=number i]):focus { caret-color: transparent !important; }";
// The caret state each frame asked for last, while a sheet call for it runs. An insert and a remove in flight together can land in either order, so the calls of a frame run one at a time and the last one applies the newest state.
const wanted_field_caret = new Map<string, boolean>();

async function set_field_caret(tab_id: number, frame_id: number, hidden: boolean): Promise<void> {
  const frame = `${tab_id}/${frame_id}`;
  const running = wanted_field_caret.has(frame);
  wanted_field_caret.set(frame, hidden);
  if (running) return;
  // The frame asks only on a change, so the first call of a run always applies.
  let applied: boolean | undefined;
  while (wanted_field_caret.get(frame) !== applied) {
    applied = wanted_field_caret.get(frame)!;
    await ignore_refusal(browser.tabs[applied ? "insertCSS" : "removeCSS"](tab_id, { code: HIDDEN_FIELD_CARET_CSS, cssOrigin: "user", frameId: frame_id }));
  }
  wanted_field_caret.delete(frame);
}

// How long the answer to a key that moved the user to another tab waits, longer than Firefox takes to show a tab that is slow to paint.
const LEFT_TAB_HOLD_MS = 500;
const LEFT_TAB_POLL_MS = 25;

// The messages content scripts, bundles and the command line page send, one entry per type. A handler that checks its own sender or request (`inspect_pick`, `find_scan`) is `any`: the other guards can only answer nothing.
export const content_handlers = (deps: ContentDeps) => {
  const { get_config, tab_modes, tab_insert, tab_item, media_discovery, tab_media, bridge, macro_replay, hint_frames, external_editor, jump_step, jump_leave, cmdline, complete_items, inspect_relay, router, router_deps, repeat_memory } = deps;
  // The tab a sender names, in the shape the mark and jump stores read.
  // A frame of a tab, or the command line panel over a locked page, for the tab it was opened over.
  const asker_of = (sender: browser.runtime.MessageSender) => deps.cmdline_panel.asker_of(sender);
  const marked_tab = (sender: browser.runtime.MessageSender) => sender.tab && { incognito: sender.tab.incognito, id: sender.tab.id, window_id: sender.tab.windowId, url: sender.tab.url, frame_id: sender.frameId };
  // The user is in another tab than the sender's by now. An unknown active tab counts as no move, so the keys still run.
  const user_left = async (tab_id: number | undefined): Promise<boolean> => {
    const active = await refused_as(router_deps.active_tab(), undefined);
    return tab_id !== undefined && active !== undefined && active.tab_id !== tab_id;
  };
  // The origin of a line's text: where the line is, by its sender, and the page it opened over, which its tab can have left by now.
  const line_is_from_addon = async (sender: browser.runtime.MessageSender, asker: Awaited<ReturnType<typeof asker_of>>): Promise<boolean> =>
    asker?.from_addon === true || text_origin_of(sender, browser.runtime.getURL(""))?.from_addon === true || (asker !== undefined && (await cmdline.opened_on_addon_page(asker.tab_id, asker.frame_id)));
  // The origin of a register message from the command line panel over a locked page, which has no tab. Undefined for a sender with a tab and for any page the background did not record as the panel.
  const panel_origin_of = async (sender: browser.runtime.MessageSender) => {
    const asker = sender.tab === undefined ? await asker_of(sender) : undefined;
    return asker && panel_text_origin(asker);
  };
  // A tab frame's mode: the holds of the tab, the bridge and the top frame's badge.
  const tab_mode_changed = (request: ModeChanged, { tab_id, tab, frame_id, sender }: Frame) => {
    // The top frame leaving insert by any route ends the hold.
    if (frame_id === 0 && request.mode !== "insert") void tab_insert.top_frame_left_insert(tab_id, request.mode).catch(warn_and_go("tab_insert.top_frame_left_insert"));
    if (request.focus === true && frame_id !== 0) void deps.browser_module.bar_focus(tab_id, frame_id);
    void media_discovery.reported(tab_id, frame_id, request.mode).catch(warn_and_go("media_discovery.reported"));
    const report = { frame_id, mode: request.mode, badge: request.badge, focus: request.focus === true, activated: request.activated, in_field: request.in_field, cross_origin: is_cross_origin(sender.url, tab.url) };
    const { documentId: document_id } = sender as LoadSender;
    void tab_media.reported(tab_id, frame_id, request.mode, report.focus, request.step === true, document_id).catch(warn_and_go("tab_media.reported"));
    void tab_item.reported(tab_id, frame_id, request.mode, request.step === true, document_id).catch(warn_and_go("tab_item.reported"));
    // The top frame may still be loading and miss the message. Its own start report brings a fresh one.
    return tab_modes.report(tab_id, report).then(({ child_mode, child_badge, child_frame, tell_top, park, parked }) => {
      // The frame that takes the focus on load is handed back through the path of `gF`. Gecko may give the focus back to the frame, and the park then ends in frame mode, as it was before parking.
      if (park) {
        const park_message = { type: "focus_page", park: true } satisfies FocusPage;
        void hand_back_parked_frame(async () => (await browser.tabs.sendMessage(tab_id, park_message, { frameId: frame_id })) === true, () => best_effort(browser.tabs.sendMessage(tab_id, park_message, { frameId: 0 })));
      }
      // The bridge shows the tab's mode, which a focused child frame or ignore mode in the top frame decides. Every top frame report publishes, as a new page's first one must, and a child frame's report does when it changed what the tab shows.
      if (frame_id === 0 || tell_top) void tab_modes.recall(tab_id).then((mode) => bridge.mode_changed(tab, mode));
      if (tell_top) void best_effort(browser.tabs.sendMessage(tab_id, { type: "frame_mode", ...(child_mode === undefined ? {} : { mode: child_mode, ...(child_badge && { badge: child_badge }), frame_id: child_frame }), ...(parked && { parked: true as const }) } satisfies FocusedFrameMode, { frameId: 0 }));
    });
  };
  return {
    run: {
      from: "any",
      run: (request, sender) => {
        // A surface is no frame of its tab, and no line of that tab is its line.
        const in_surface = is_surface_frame(sender.frameId);
        const surface_kind = in_surface ? surface_kind_of_sender(sender) : undefined;
        const from_line = request.from_line === true && !in_surface;
        if (sender.tab?.id !== undefined && sender.frameId !== undefined && !in_surface) void media_discovery.key_ran(sender.tab.id, sender.frameId, request.mode).catch(warn_and_go("media_discovery.key_ran"));
        const answer = get_config().then(async (config) => {
          const asker = from_line ? await asker_of(sender) : undefined;
          const from_open_line = asker !== undefined && (await cmdline.is_opener(asker.tab_id, asker.frame_id));
          // Read before the panel's record goes. The sender is the browser's word, so a page that leaves `from_line` out still counts.
          const from_addon = await line_is_from_addon(sender, asker);
          // The panel's line has no tab, and runs its command from the tab it was opened over.
          const panel_tab_id = sender.tab === undefined ? asker?.tab_id : undefined;
          const from_recorded_panel = panel_tab_id !== undefined;
          // A tab verb of list mode, which the line page sends itself and stays open for.
          const keeps_line_open = from_open_line && request.skip_repeat === true;
          // Enter ends the panel's line. Its command can open a new panel, which the record must not outlive.
          if (from_recorded_panel && !keeps_line_open) await deps.cmdline_panel.closed(sender);
          const tab_id = sender.tab?.id ?? panel_tab_id;
          await macro_replay.wait_unless_from(in_surface ? undefined : tab_id);
          // A line drawn in the top frame for a subframe's keys runs its command in that subframe, if that frame is still there.
          // The line page of a tab has no content script, so its own run acts and toasts in the top frame that hosts it.
          const frame_id = (from_line ? await cmdline.target_of(tab_id) : undefined) ?? (from_open_line && !from_recorded_panel ? 0 : sender.frameId);
          const page = sender.tab?.url ? { url: sender.tab.url, ...(sender.tab.title ? { title: sender.tab.title } : {}) } : undefined;
          const settled = with_site_engines(request.invocations, config.search_engines, page);
          if ("unfit_letter" in settled) {
            const refusal = { id: "open.search", message: `No ${settled.unfit_letter} search for this site` };
            // Whether the tab's site has the search is a fact of the tab, so a surface's key says it there.
            if (!in_surface || place_of(request.invocations, (id) => registry.get(id), surface_kind) === "tab") await router_deps.show_refusal(tab_id, refusal, in_surface ? 0 : sender.frameId);
            return in_surface ? { ok: true as const } : { ok: false as const, refusal };
          }
          return router.run({
            invocations: settled.invocations,
            mode: request.mode,
            may_prompt: true,
            ...(request.repeat === true && { repeat: true as const }),
            ...(in_surface || request.skip_repeat === true || (request.from_hints === true && request.invocations.length === 1 && request.invocations[0]?.id === "open.url") ? { skip_repeat: true } : {}),
            ...(tab_id === undefined ? {} : { sender_tab_id: tab_id }),
            ...(in_surface && sender.tab && { is_private: sender.tab.incognito, ...(sender.tab.windowId !== undefined && { window_id: sender.tab.windowId }) }),
            ...(surface_kind && { surface_kind }),
            ...(frame_id === undefined ? {} : { frame_id }),
            // The panel's page is web-accessible, so `is_own_page` refuses it, and its record stands for the trust.
            ...(!deps.is_own_page(sender) && !from_recorded_panel && { from_page: true }),
            ...(from_addon && { from_addon }),
            ...(from_line && { from_line: true as const }),
            ...(from_open_line && { from_open_line: true as const }),
            ...(from_recorded_panel && { from_panel: true as const }),
          });
        });
        // Only a leaf of the page's key flow says `repeat`, and only its first press can hold the keys behind it.
        if (in_surface || request.repeat !== false) return answer;
        return answer.then(async (response) => {
          if (!(await user_left(sender.tab?.id))) return response;
          // The tab left stays in view, and gets the keys, until Firefox shows the new one. Its page ends the hold once it is hidden, so the late answer keeps the hold up to then. A tab that stays in view, as in another window, gets no such event, and its hold ends here.
          // Nor does a tab the user comes straight back to, so the wait ends at the return and the keys typed from then on run.
          for (let waited = 0; waited < LEFT_TAB_HOLD_MS && (await user_left(sender.tab?.id)); waited += LEFT_TAB_POLL_MS) await new Promise((resolve) => setTimeout(resolve, LEFT_TAB_POLL_MS));
          return { ...response, left: true as const };
        });
      },
    },
    mode_changed: {
      from: "any",
      run: (request, sender) => {
        // A panel's mode is no mode of its context tab: it goes to the panel's own entry, and the panel hears nothing back.
        const surface = surface_of_frame(sender.frameId ?? 0);
        if (surface !== undefined) return void deps.browser_module.surface_report(surface, { mode: request.mode, ...(request.badge !== undefined && { badge: request.badge }) });
        const frame = frame_of(sender);
        return frame && tab_mode_changed(request, frame);
      },
    },
    // A reply is not needed, and a bar that is not up ignores the report. A panel's goes to its own entry.
    bar_state: {
      from: "any",
      run: (request, sender) => {
        const surface = surface_of_frame(sender.frameId ?? 0);
        if (surface !== undefined) return void deps.browser_module.surface_report(surface, { bar: request });
        const frame = frame_of(sender);
        return void (frame && deps.browser_module.bar_report(frame.tab_id, frame.frame_id, frame.tab.incognito === true, request));
      },
    },
    leave_tab_insert: { from: "tab", run: (_request, { tab_id }) => tab_insert.leave(tab_id) },
    load_bundle: { from: "any", run: (request, sender) => bundle_loader.answer(sender, request.name, request.retry) },
    list_keys: {
      from: "any",
      run: (request, sender) => {
        const tab = sender.tab;
        const page = tab?.url ? { url: tab.url, ...(tab.title ? { title: tab.title } : {}) } : undefined;
        const located = sender_at(sender, request.url);
        // The route table keeps a panel's ask from here. Rows of the stores and the tab must never reach a panel that another add-on reads.
        const in_chat = surface_kind_of_sender(sender) === "chat";
        if (is_surface_frame(sender.frameId) && !in_chat) return Promise.resolve({ title: [], rows: [], border: "square" as const });
        // The tab page of another add-on reads the closed roots DesertFox draws, so it gets no row of a store, as a panel gets none.
        const withheld = text_origin_of(sender, browser.runtime.getURL(""))?.from_addon === true;
        return get_config().then((config) =>
          list_keys(browser.storage.local, (id) => registry.get(id), request, {
            availability: {
              page,
              requirement_of: requirement_lookup(config),
              site_engine_label_of: (invocation) => config.search_engines[site_engine_for(config.search_engines, invocation.site_search?.engines ?? [], page) ?? ""]?.label,
            },
            addresses: rule_addresses_of(located),
            // The chatbot's page lists the keys that work there, and no row of a store.
            ...(in_chat && { own: CHAT_PAGE_KEYS, walks: (invocations: readonly BoundInvocation[]) => place_of(invocations, (id) => registry.get(id), "chat") === "tab" }),
            ...(withheld || in_chat
              ? { withheld: true }
              : {
                  registers: () => browser_register_store.items(tab?.incognito === true),
                  marks: () => browser_mark_store.items(sender.url ?? "", tab?.incognito === true),
                  quickmarks: () => browser_quickmark_store.table(config.quickmarks, tab?.incognito === true),
                  macros: () => browser_register_store.macro_items(tab?.incognito === true),
                  workspaces: () => browser_workspaces.rows(tab?.incognito === true ? undefined : tab?.windowId),
                  current_container: async () => (await container_stores()).find((store) => store.cookie_store_id === tab?.cookieStoreId)?.name,
                }),
          }),
        );
      },
    },
    read_repeat_preview: {
      from: "any",
      run: (_request, sender) => get_config().then((config) => answer_repeat_preview({ is_private: sender.tab?.incognito === true, enabled: effective_settings(config.settings).which_key_repeat }, repeat_memory, (id) => registry.get(id))),
    },
    issue_cmdline_ticket: { from: "any", run: (request, sender) => cmdline.issue_ticket(sender.tab?.id, Number.isInteger(request.target_frame) ? request.target_frame : undefined) },
    relay: {
      from: "any",
      run: (request, sender) => {
        // A surface asks only for the line or the key list over the page, so its relay never reaches a frame of the context tab. The page of that line sends its find steps back to the surface. A popup's page code opens only a search line, whatever it sends.
        if (is_surface_frame(sender.frameId)) {
          const surface = surface_of_frame(sender.frameId!);
          if (request.id === "help.whichkey" && surface !== undefined) return deps.browser_module.surface_report(surface, { list: true }).then(() => undefined);
          const may_open = request.id === "cmdline.open" && (surface_kind_of_sender(sender) === "sidebar" || request.args.search === "forward" || request.args.search === "backward");
          return may_open && sender.tab?.id !== undefined ? deps.cmdline_panel.open_for_surface(sender.tab.id, sender.frameId!, request.args, text_origin_of(sender, browser.runtime.getURL(""))?.addon) : Promise.resolve(undefined);
        }
        const refused = { ok: false as const, message: "relay refused" };
        if (sender.tab === undefined) return deps.cmdline_panel.line_step(sender, request.id, request.args).then((sent) => (sent ? { ok: true as const } : refused));
        const plan = relay_plan(request, sender.frameId);
        return plan && sender.tab.id !== undefined ? send_to_tab(sender.tab.id, { type: "run_in_content", invocations: [plan.invocation] }, plan.frame_id) : Promise.resolve(refused);
      },
    },
    frame_cue: {
      from: "tab",
      run: (request, { tab_id, frame_id }) =>
        // A frame that asks names itself. The top page cannot name the frame of another site that it focuses, so its mark covers the next first focus of any frame.
        tab_modes.expect_entry(tab_id, frame_id === 0 ? undefined : frame_id).then(() => (request.toast ? deps.frame_cue(tab_id) : undefined)),
    },
    open_cmdline: { from: "any", run: (request, sender) => get_config().then(() => cmdline.open(request.ticket, sender.tab?.id, sender.frameId, sender.tab?.windowId, sender.tab, sender.tab?.incognito === true, request.mode)) },
    open_panel_cmdline: { from: "any", run: (_request, sender) => get_config().then(() => deps.cmdline_panel.opened(sender)) },
    take_panel_keys: { from: "any", run: (_request, sender) => deps.cmdline_panel.take_keys(sender) },
    close_panel_cmdline: { from: "any", run: (_request, sender) => deps.cmdline_panel.closed(sender) },
    record_cmdline: {
      from: "any",
      run: async (request, sender) => {
        // A panel page whose record is gone cannot say what it was opened over, so its line is not kept.
        const asker = await asker_of(sender);
        if (!asker) return;
        await cmdline.record(request.text, { is_private: asker.incognito, from_addon: await line_is_from_addon(sender, asker) });
      },
    },
    complete_items: { from: "any", run: async (request, sender) => complete_items.answer(request.kind, await asker_of(sender)) },
    open_help: {
      from: "any",
      run: async (request, sender) => {
        const asker = await asker_of(sender);
        await deps.open_help.open(request.command_id, asker?.tab_id ?? sender.tab?.id, asker?.frame_id ?? sender.frameId);
      },
    },
    record_step: {
      from: "any",
      run: (request, sender) => {
        // The turn is entered before the first await, so records land in arrival order and a `.` that arrives next waits for this write.
        const origin = { ...(text_origin_of(sender, browser.runtime.getURL("")) ?? { is_private: false, from_addon: false }), ...(request.pick === true && { from_pick: true }), ...(request.vim_insert === true && { vim_insert: true }) };
        const checked = repeat_memory.in_turn(async (unqueued) => {
          await get_config();
          const steps = page_steps(request, (id) => registry.get(id), { search_engines: await deps.get_search_engine_names(), containers: await container_names() });
          if (steps) await create_step_recorder({ get_command: (id) => registry.get(id), repeat_memory: unqueued })(steps, page_outcome(request), origin);
          return steps;
        });
        return Promise.all([checked, browser_macro_recorder.record_page(checked, page_outcome(request), origin)]).then(() => undefined);
      },
    },
    read_keymap: {
      from: "any",
      run: (request, sender) => {
        // The chatbot's page has the stored keymap cut to its own keys, so every other key reaches the background, which runs it on the tab or refuses it with a toast. It shares no mode with the tab and draws its own badge.
        const in_chat = surface_kind_of_sender(sender) === "chat";
        const reply = () =>
          browser_macro_recorder
            .register_of(sender.tab?.incognito === true)
            .catch(warn_and_go("macro register_of"))
            .then(async (recording) =>
              read_keymap_reply(
                browser.storage.local,
                rule_addresses_of(sender_at(sender, request.url)),
                in_chat ? undefined : recording,
                in_chat || sender.tab?.id === undefined || sender.frameId === undefined
                  ? undefined
                  : () => join_mode(request.join, () => tab_insert.join(sender.tab!.id!, sender.frameId!), () => tab_media.join(sender.tab!.id!, sender.frameId!, (sender as LoadSender).documentId), () => tab_item.join(sender.tab!.id!, sender.frameId!, (sender as LoadSender).documentId)),
                !in_chat && (await deps.browser_module.bar_active()),
                in_chat ? (_key, value) => ((value as TreeLeaf | null)?.kind === "leaf" ? chat_leaf_in_place(CHAT_PAGE_KEYS, value as TreeLeaf) : value) : undefined,
              ),
            );
        return reply_after_hold(macro_replay, (tab_id, frame_id) => send_to_tab(tab_id, { type: "replay_hold" }, frame_id), in_chat ? undefined : sender.tab?.id, sender.frameId, reply);
      },
    },
    // The part of the page's keymap that a locked page cannot read from its snapshot. The address is the browser's own for the tab. Only the insert join is exact, because the call has no document id to ask the media and item holds with.
    read_keymap_state: {
      from: "any",
      run: async (request, sender) => {
        // `bar` is said whatever the bar does, so the panel draws no badge and reports its mode and keys, and it learns nothing of the bar. The holds and the recording are the tab's. The kind tells the page code whether Escape leaves to the page.
        if (is_surface_frame(sender.frameId)) {
          const kind = surface_kind_of_sender(sender);
          return sender.url === undefined ? undefined : { address: sender.url, own: own_keys_of(kind), bar: true as const, ...(kind && kind !== "chat" && { kind }) };
        }
        const tab_id = sender.tab?.id;
        const address = sender.tab?.url;
        if (tab_id === undefined || address === undefined || !(await deps.is_locked_tab(tab_id))) return undefined;
        const [recording, bar, join] = await Promise.all([
          browser_macro_recorder.register_of(sender.tab?.incognito === true).catch(warn_and_go("macro register_of")),
          deps.browser_module.bar_active(),
          join_mode(request.join, () => tab_insert.join(tab_id, 0), () => Promise.resolve(false), () => Promise.resolve(false)),
        ]);
        return { address, ...(recording !== undefined && { recording }), ...(join === "insert" && { join }), ...(bar && { bar: true as const }), ...(text_origin_of(sender, browser.runtime.getURL(""))?.from_addon && { addon_page: true as const }) };
      },
    },
    // The keys typed in a tab the replay left are dropped, as those of a failed replay.
    replay_end: {
      from: "any",
      run: async (_request, sender) => {
        const { ok } = await macro_replay.ended();
        return { ok: ok && (is_surface_frame(sender.frameId) || !(await user_left(sender.tab?.id))) };
      },
    },
    replay_stop: { from: "any", run: () => void macro_replay.stop() },
    find_scan: {
      from: "any",
      // A request that is no scan gets no answer. The sender's type leaves that out, because the content script always sends a well-formed scan.
      run: (request, sender) => (is_scan_request(request) ? deps.find_scan.answer(request, is_surface_frame(sender.frameId) ? `${sender.frameId}` : `${sender.tab?.id}:${sender.frameId}`) : (undefined as never)),
    },
    image_action: { from: "any", run: (request, sender) => is_picked_capture(request) ? capture_picked_in_browser(request, { tab_id: sender.tab?.id, frame_id: sender.frameId, document_id: (sender as { documentId?: string }).documentId }) : run_image_action(image_deps, request, { incognito: sender.tab?.incognito === true, cookie_store_id: sender.tab?.cookieStoreId }) },
    context_menu_pick: { from: "any", run: (request, sender) => open_picked_menu(deps.context_menu_pick, sender.tab?.id, sender.frameId, request.x, request.y) },
    inspect_pick: { from: "any", run: (_request, sender) => (sender.tab?.id === undefined ? Promise.resolve({ ok: false as const, message: "No tab to inspect" }) : inspect_relay.pick(sender.tab.id)) },
    read_hint_selectors: { from: "any", run: (request, sender) => hint_selectors_reply(browser.storage.local, sender_at(sender, request.url).url) },
    read_strip_patterns: { from: "any", run: (request) => strip_patterns_for(browser.storage.local, request.address) },
    register_read: { from: "any", run: async (request, sender) => answer_register_request(browser_register_store, request, sender, browser.runtime.getURL(""), await panel_origin_of(sender)) },
    register_write: { from: "any", run: async (request, sender) => answer_register_request(browser_register_store, request, sender, browser.runtime.getURL(""), await panel_origin_of(sender)) },
    register_yank: {
      from: "any",
      run: async (request, sender) => {
        const answer = await answer_register_request(browser_register_store, request, sender, browser.runtime.getURL(""), await panel_origin_of(sender));
        // A `"+` yank that the clipboard refused: the page hosts drop the answer, so the user hears it from here.
        if (answer?.ok === false && request.written !== true && register_kind(request.name) === "clipboard" && sender.tab?.id !== undefined) await best_effort(router_deps.show_refusal(sender.tab.id, { id: "vim.operator", message: answer.message ?? "Could not copy to the clipboard" }, sender.frameId));
        return answer;
      },
    },
    mark_set: { from: "any", run: (request, sender) => answer_mark_request(browser_mark_store, request, marked_tab(sender), deps.global_mark_jump) },
    mark_jump: { from: "any", run: (request, sender) => answer_mark_request(browser_mark_store, request, marked_tab(sender), deps.global_mark_jump) },
    mark_step: { from: "any", run: (request, sender) => answer_mark_step(browser_mark_store, request, sender.tab && { incognito: sender.tab.incognito }) },
    jump_push: { from: "any", run: (request, sender) => jump_step(request, marked_tab(sender)) },
    jump_step: { from: "any", run: (request, sender) => jump_step(request, marked_tab(sender)) },
    jump_leave: { from: "any", run: (request, sender) => jump_leave.leave(request, marked_tab(sender), sender.url ?? "").catch(warn_and_go("jump_leave.leave")) },
    editor_open: {
      from: "frame",
      run: (request, { tab_id, frame_id, sender }) => {
        const stamp = external_editor.navigation_stamp(tab_id);
        return get_config().then(async () => external_editor.open(tab_id, frame_id, request, await ext_of_request(request.ext, () => deps.editor_ext_for(rule_addresses_of(sender_at(sender, request.url)))), text_origin_of(sender, browser.runtime.getURL("")) ?? { is_private: false, from_addon: false }, stamp));
      },
    },
    hint_frames_start: { from: "frame", run: (request, { tab_id, frame_id }) => hint_frames.start(tab_id, frame_id, request) },
    hint_frames_report: { from: "frame", run: (request, { tab_id, frame_id }) => hint_frames.report(tab_id, frame_id, request.session_id, request.count, request.texts, request.hidden_frames) },
    hint_frames_typed: { from: "frame", run: (request, { tab_id, frame_id }) => hint_frames.typed(tab_id, frame_id, request.session_id, request.typed, request.matches && { matches: request.matches, active: request.active }) },
    hint_frames_pick: { from: "frame", run: (request, { tab_id, frame_id }) => hint_frames.pick(tab_id, frame_id, request.session_id, request.label, request.keys) },
    hint_frames_end: { from: "frame", run: (request, { tab_id, frame_id }) => hint_frames.end(tab_id, frame_id, request.session_id) },
    hint_frames_unhover: { from: "frame", run: (request, { tab_id }) => hint_frames.unhover(tab_id, request.session_id) },
    media_pin: { from: "frame", run: (_request, { tab_id, frame_id }) => tab_media.pin(tab_id, frame_id) },
    // A user sheet with `!important` beats the page's own rules, and the page sees no change in its DOM.
    field_caret: { from: "frame", run: (request, { tab_id, frame_id }) => set_field_caret(tab_id, frame_id, request.hidden) },
    quality_report: {
      from: "any",
      run: (request, sender) => {
        quality_reports.receive(sender.tab?.id, sender.frameId, request);
        return rule_for_report(request, { is_disabled: read_disabled, value_for_frame: () => media_quality_reply(browser.storage.local, sender_at(sender, request.url).url) });
      },
    },
    quality_probe: { from: "any", run: (request, sender) => deps.media_quality.probe_reported(sender.tab?.id, sender.frameId, request.address) },
    record_timing: { from: "any", run: (request) => void accept_hint_timing(browser_timing_log, request) },
    snippet_run: { from: "any", run: (request, sender) => get_config().then(() => deps.snippets.handle_call(request, { tab_id: sender.tab?.id, frame_id: sender.frameId })) },
  } satisfies Handlers<keyof ContentRequests>;
};
