// The command line on a locked page: DesertFox's own `cmdline.html` in a panel the browser module opens over the tab (see docs/design/browser_module.md, "The command line panel").
// The panel's page has no tab of its own, so the background records the panel the module opened, and every message of that page reads the tab from the record.

import { LINE_KEYS_TAKE_KIND, line_keys_of } from "../shared/browser_module_protocol.ts";
import type { ModuleArgs } from "../shared/browser_module_protocol.ts";
import { cleaned_find_text, find_direction_of, find_mode_of, STRIP_FIND_MODE } from "../shared/find_line.ts";
import { CMDLINE_PANEL_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import type { CmdlineOpened, Outcome, PanelCmdlineOpened } from "../shared/messages/content.ts";
import type { BoundInvocation } from "../shared/invocation.ts";
import { keep_chain, refused_as, warn_and_go } from "../shared/swallow.ts";
import { is_placement } from "../shared/ui_style_placement.ts";
import type { Placement } from "../shared/ui_style_placement.ts";
import type { CallResult } from "./browser_module_call.ts";
import type { Asker } from "./complete_items.ts";
import { cleaned_line } from "./selection_ask.ts";

// The panel is no frame of the tab. The line it opens marks this id as the tab's opener, so the opener checks of the in-page line admit the panel's page and no frame of the tab.
export const PANEL_FRAME_ID = -1;

// A line opened for the keys of another add-on's panel (`surfaces.ts`): the panel's frame id and the id of the line there. The line's find steps and its end go to that frame alone, named by that id.
export type SurfaceLine = { frame: number; line: string };

// `url` is the panel page's own address, with the key the module made for it, so only that page is admitted. `from_addon` says `text` came from a page of another add-on: the caller says so, or the tab showed one when the panel was asked for. `addon` is that add-on's origin, the key of its private unnamed register, when the page it came from named one. `opened` is set once the page took its data.
type PanelRecord = { tab_id: number; window_id: number; incognito: boolean; mode: string; text: string; url: string; opened: boolean; place?: Placement; from_addon?: true; addon?: string; surface_line?: SurfaceLine };

export type PanelTab = { tab_id: number; window_id: number; incognito: boolean; url?: string | undefined; index?: number | undefined; cookieStoreId?: string | undefined };

export type PanelSender = { id?: string | undefined; url?: string | undefined; frameId?: number | undefined; tab?: { id?: number | undefined; windowId?: number | undefined; incognito?: boolean | undefined } | undefined };

export type CmdlinePanelDeps = {
  session: Pick<typeof browser.storage.session, "get" | "set" | "remove">;
  extension_id: string;
  // The address of `cmdline.html`. The module loads it with `?panel=` and its key.
  page_url: string;
  get_tab: (tab_id: number) => Promise<PanelTab | undefined>;
  is_other_addon_page: (address: string | undefined) => boolean;
  // The origin (`moz-extension://<uuid>`) of the other add-on that an address is a page of.
  addon_origin_of: (address: string | undefined) => string | undefined;
  call: (kind: string, args: ModuleArgs) => Promise<CallResult>;
  // Where the style and the `cmdline_position` setting put a line now.
  read_place: () => Promise<Placement>;
  // Whether the module's hello says `cmdline_place`. A module that does not refuses a `place` arg, so the line would fall to the address bar.
  module_takes_place: () => Promise<boolean>;
  // Whether the module's hello says `cmdline_escape`: it keeps Firefox from closing the panel on Escape, so the page sees the key. Without it vim mode stays off in the panel.
  module_keeps_escape: () => Promise<boolean>;
  // Whether the module's hello says `cmdline_keys`: it holds the keys typed while the panel opens until the page asks for them.
  module_holds_keys: () => Promise<boolean>;
  // The command line service's data for a line of this tab, after a ticket it issues and redeems itself.
  open_line: (tab: PanelTab, frame_id: number, mode: string) => Promise<CmdlineOpened | undefined>;
  // Runs a handler of the `cmdline` bundle in the frame of a surface.
  push: (frame_id: number, id: "cmdline.find_text" | "cmdline.find_end" | "cmdline.end", args: Record<string, unknown>) => Promise<unknown>;
};

// The port of a surface line's page, `SURFACE_LINE_PORT_NAME`.
export type LinePort = { sender?: PanelSender | undefined; disconnect: () => void; onDisconnect: { addListener: (listener: () => void) => void } };

// The surface holds its keys until the line's page holds its port, so a line that never loads must not hold them longer than this.
export const SURFACE_LINE_CONNECT_MS = 3000;
const MAX_LINE_ID_CHARS = 64;
export const NO_VIM_NEEDS_MODULE = "Vim editing here needs a newer browser module";
export const NO_VIM_IN_FIND_LINE = "Vim editing does not work in the search of a panel or the tab strip";
const MAX_PREFILL_CHARS = 1024;

// The module's reply to `cmdline_panel.open`, foreign input: the key of the page it loads and, from a module without `cmdline_keys`, the text typed while the line opened.
const PANEL_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_TYPED_CHARS = 64;
function panel_reply_of(value: string | undefined): { key: string; typed: string } | undefined {
  let reply: unknown;
  try {
    reply = JSON.parse(value ?? "");
  } catch {
    return undefined;
  }
  const { key, typed } = (typeof reply === "object" && reply !== null ? reply : {}) as { key?: unknown; typed?: unknown };
  if (typeof key !== "string" || !PANEL_KEY.test(key)) return undefined;
  return { key, typed: typeof typed === "string" ? cleaned_line(typed, MAX_TYPED_CHARS) : "" };
}

const is_surface_line = (line: unknown): line is SurfaceLine => Number.isInteger((line as SurfaceLine | null)?.frame) && typeof (line as SurfaceLine).line === "string";
const is_record = (value: unknown): value is PanelRecord => {
  const record = value as Partial<PanelRecord> | null | undefined;
  return typeof record === "object" && record !== null && Number.isInteger(record.tab_id) && Number.isInteger(record.window_id) && typeof record.incognito === "boolean" && typeof record.mode === "string" && typeof record.text === "string" && typeof record.url === "string" && typeof record.opened === "boolean" && (record.place === undefined || is_placement(record.place)) && (record.surface_line === undefined || is_surface_line(record.surface_line)) && (record.addon === undefined || typeof record.addon === "string");
};

// A frame of a tab, by its sender.
export const frame_asker_of = (sender: PanelSender): Asker | undefined => {
  const { id, windowId, incognito } = sender.tab ?? {};
  return id === undefined || windowId === undefined || sender.frameId === undefined ? undefined : { tab_id: id, frame_id: sender.frameId, window_id: windowId, incognito: incognito === true };
};

export function create_cmdline_panel(deps: CmdlinePanelDeps) {
  const read = async (): Promise<PanelRecord | undefined> => {
    const value: unknown = (await deps.session.get(CMDLINE_PANEL_STORAGE_KEY))[CMDLINE_PANEL_STORAGE_KEY];
    return is_record(value) ? value : undefined;
  };
  const write = (record: PanelRecord) => deps.session.set({ [CMDLINE_PANEL_STORAGE_KEY]: record });
  const remove = () => deps.session.remove(CMDLINE_PANEL_STORAGE_KEY);

  // Every change to the record waits for the one before, so an open, a page's claim and a forget never interleave: none deletes or overwrites a record written after it read.
  // A page that asks while its panel's open still waits for the module's reply finds the record once the reply is in.
  let last_change: Promise<unknown> = Promise.resolve();
  const in_turn = <T>(change: () => Promise<T>): Promise<T> => {
    const done = last_change.then(change);
    last_change = keep_chain(done);
    return done;
  };
  const forget_if = (stale: (record: PanelRecord) => boolean) =>
    in_turn(async () => {
      const record = await read();
      if (record && stale(record)) await remove();
    });

  // The panel page alone: DesertFox's own `cmdline.html` with no tab, at the address with this panel's key. Another copy of the page, framed or opened anywhere, has another address or a tab.
  const is_panel_page = (sender: PanelSender, record: PanelRecord): boolean => sender.id === deps.extension_id && sender.tab === undefined && sender.url === record.url;

  // Asks the module, then records the panel it opened. False when the module refused or did not answer, so the caller falls back to the address bar. A refusal leaves the record as it was.
  const open = (tab_id: number, text: string, mode = "normal", from_addon = false, from_strip = mode === STRIP_FIND_MODE, surface_line?: SurfaceLine, surface_addon?: string): Promise<boolean> =>
    in_turn(async () => {
      const tab = await deps.get_tab(tab_id);
      if (!tab) return false;
      // A find line stays at the bottom, as on a web page. So does every line for a module that cannot place it, and the page draws the same place the module used.
      const wanted: Placement = find_direction_of(mode) ? "bottom" : await refused_as(deps.read_place(), "bottom");
      const place = wanted !== "bottom" && (await refused_as(deps.module_takes_place(), false)) ? wanted : "bottom";
      // A line of the strip asks the module to give the focus back to the strip, not to the page.
      const answer = await deps.call("cmdline_panel.open", { tab_id, ...(from_strip && { strip: 1 }), ...(place !== "bottom" && { place }) });
      const reply = answer.ok ? panel_reply_of(answer.value) : undefined;
      if (!reply) return false;
      // A surface line names its own add-on, or none: the context tab may show another one. Any other line is the tab's.
      const addon = surface_line ? surface_addon : deps.addon_origin_of(tab.url);
      await write({ tab_id, window_id: tab.window_id, incognito: tab.incognito, mode, text: text + reply.typed, url: `${deps.page_url}?panel=${reply.key}`, opened: false, place, ...((from_addon || deps.is_other_addon_page(tab.url)) && { from_addon: true as const }), ...(addon !== undefined && { addon }), ...(surface_line && { surface_line }) });
      return true;
    });

  // The surface line of the recorded panel, when `sender` is that panel's page. `find_only` asks for a search line alone, so the text of a `:` line never reaches the panel.
  const surface_line_of = async (sender: PanelSender, find_only = false): Promise<SurfaceLine | undefined> => {
    const record = await read();
    if (find_only && !find_direction_of(record?.mode ?? "")) return undefined;
    return record?.opened && is_panel_page(sender, record) ? record.surface_line : undefined;
  };
  // Each line id that waits for its page's port. Only an answer the surface awaits, so a lost one costs a timer.
  const port_waits = new Map<string, (connected: boolean) => void>();

  return {
    open,
    // `cmdline.open` relayed by a surface's page code: the line over its context tab, as from the strip, so the focus goes back to the surface. Its text comes from another add-on's place.
    // The answer waits for the line page's port, as the surface holds its keys until then.
    open_for_surface: async (tab_id: number, frame: number, args: Record<string, unknown>, addon?: string): Promise<Outcome> => {
      const { remote_id, search, text } = args;
      const failed: Outcome = { ok: false, message: "The command line did not open" };
      if (typeof remote_id !== "string" || remote_id.length > MAX_LINE_ID_CHARS) return failed;
      const mode = search === "forward" || search === "backward" ? find_mode_of(search) : "normal";
      let connected!: (yes: boolean) => void;
      const waited = new Promise<boolean>((resolve) => (connected = resolve));
      const timer = setTimeout(connected, SURFACE_LINE_CONNECT_MS, false);
      port_waits.set(remote_id, connected);
      const opening = open(tab_id, typeof text === "string" ? cleaned_line(text, MAX_PREFILL_CHARS) : "", mode, true, true, { frame, line: remote_id }, addon);
      if (!(await opening.catch(warn_and_go("surface line", false)))) connected(false);
      const opened = await waited;
      clearTimeout(timer);
      port_waits.delete(remote_id);
      return opened ? { ok: true } : failed;
    },
    // The port of a surface line's page. Its end is the end of the line, which the surface hears, also when Escape, a tab switch or a closed window ended it.
    // A port that nobody waits for came after the surface gave up, so it is cut and the page closes its line.
    connect_line: (port: LinePort): void => {
      const line = surface_line_of(port.sender ?? {});
      port.onDisconnect.addListener(() => void line.then((found) => found && deps.push(found.frame, "cmdline.end", { remote_id: found.line })).catch(warn_and_go("surface line end")));
      void line
        .then((found) => {
          const waiting = found && port_waits.get(found.line);
          if (waiting) waiting(true);
          else port.disconnect();
        })
        .catch(warn_and_go("surface line port"));
    },
    // A find step of a surface line's page, for the panel it searches. False for any other sender or step.
    line_step: async (sender: PanelSender, id: string, args: Record<string, unknown>): Promise<boolean> => {
      const found = id === "cmdline.find_text" || id === "cmdline.find_end" ? await surface_line_of(sender, true) : undefined;
      if (!found) return false;
      await deps.push(found.frame, id as "cmdline.find_text", id === "cmdline.find_text" ? { remote_id: found.line, text: cleaned_find_text(typeof args.text === "string" ? args.text : "") } : { remote_id: found.line, keep: args.keep === true });
      return true;
    },
    // The answer to `open_panel_cmdline`: once per recorded panel, and only while its tab is still in the window it was recorded in.
    opened: async (sender: PanelSender): Promise<PanelCmdlineOpened | undefined> => {
      const record = await in_turn(async () => {
        const unclaimed = await read();
        if (!unclaimed || unclaimed.opened || !is_panel_page(sender, unclaimed)) return undefined;
        await write({ ...unclaimed, opened: true });
        return unclaimed;
      });
      if (!record) return undefined;
      const tab = await deps.get_tab(record.tab_id);
      if (!tab || tab.window_id !== record.window_id) return undefined;
      const opened = await deps.open_line(tab, PANEL_FRAME_ID, record.mode);
      if (!opened) return undefined;
      // Escape reaches the page only through a module that says so, and not in a find line that Escape ends.
      const no_vim = !(await refused_as(deps.module_keeps_escape(), false)) ? NO_VIM_NEEDS_MODULE : record.mode === STRIP_FIND_MODE || (record.surface_line && find_direction_of(record.mode)) ? NO_VIM_IN_FIND_LINE : undefined;
      const holds_keys = await refused_as(deps.module_holds_keys(), false);
      return { ...opened, text: record.text, mode: record.mode, place: record.place ?? "bottom", ...(holds_keys && { holds_keys: true as const }), ...(record.surface_line && { surface: true as const }), ...(no_vim !== undefined && { no_vim, vim_on_escape: false }) };
    },
    // The answer to `take_panel_keys`: the keys typed while the panel of this page opened, as tokens. None for any other page, and none the second time.
    take_keys: async (sender: PanelSender): Promise<string[]> => {
      const record = await read();
      if (!record?.opened || !is_panel_page(sender, record)) return [];
      const answer = await deps.call(LINE_KEYS_TAKE_KIND, { panel: record.url.slice(`${deps.page_url}?panel=`.length) });
      return answer.ok ? line_keys_of(answer.value) : [];
    },
    // Who asks: a frame of a tab, or the panel page for the tab it was opened over. Undefined for anyone else.
    asker_of: async (sender: PanelSender): Promise<(Asker & { from_addon?: true; addon?: string }) | undefined> => {
      if (sender.tab) return frame_asker_of(sender);
      const record = await read();
      return record?.opened && is_panel_page(sender, record) ? { tab_id: record.tab_id, frame_id: PANEL_FRAME_ID, window_id: record.window_id, incognito: record.incognito, ...(record.from_addon && { from_addon: true as const }), ...(record.addon !== undefined && { addon: record.addon }) } : undefined;
    },
    // The panel page ended its line (Enter or Escape).
    closed: (sender: PanelSender): Promise<void> => forget_if((record) => is_panel_page(sender, record)),
    // The panel's tab closed or began a load.
    forget: (tab_id: number): Promise<void> => forget_if((record) => record.tab_id === tab_id),
    // Another tab of the panel's window came to the front, or another window took the focus: Firefox closes the panel then.
    left: (window_id: number): Promise<void> => forget_if((record) => record.window_id === window_id),
    focused: (window_id: number): Promise<void> => forget_if((record) => record.window_id !== window_id),
  };
}

export type CmdlinePanel = ReturnType<typeof create_cmdline_panel>;

export type DevtoolsCmdlineDeps = {
  open: (tab_id: number) => Promise<boolean>;
  // The notice for a refusal. With no tab id it is a desktop notice, since the tab in front may sit behind a DevTools window.
  refuse: (tab_id: number | undefined, message: string) => Promise<unknown>;
};

// The `:` key in DevTools (docked, in a window of its own or in a toolbox tab). The module names the tab the toolbox inspects, as chrome read it, and the line acts on that tab, as a line of any panel does.
// A reply is the module's cue to stop waiting. A refusal is a notice and no throw, since the key is already taken.
export function create_devtools_cmdline_handlers(deps: DevtoolsCmdlineDeps) {
  return {
    "devtools_cmdline.ask": async (args: ModuleArgs): Promise<void> => {
      const tab_id = Number.isInteger(args.tab_id) ? (args.tab_id as number) : undefined;
      if (tab_id === undefined) return void (await deps.refuse(undefined, "The command line cannot tell which tab this DevTools inspects, so it does not open here"));
      if (!(await deps.open(tab_id))) await deps.refuse(tab_id, "The command line did not open over DevTools");
    },
  };
}

export type RangeLineDeps = {
  text_of: (invocation: BoundInvocation) => Promise<string>;
  open: (tab_id: number, text: string) => Promise<boolean>;
  refuse: (tab_id: number, command_id: string, message: string) => Promise<unknown>;
};

// The line of a prompted row of the strip's tab range. Always the panel: the in-page line would open under a focus that stays in the strip.
export const create_range_line =
  (deps: RangeLineDeps) =>
  async (tab_id: number, invocation: BoundInvocation): Promise<void> => {
    const opened = await deps.open(tab_id, await deps.text_of(invocation)).catch(warn_and_go("range_line", false));
    if (!opened) await deps.refuse(tab_id, invocation.id, "The command line did not open");
  };
