// The command line drawn in a sidebar panel of another add-on (`surfaces.ts`): DesertFox's own `cmdline.html` in a frame of the panel's page. Firefox gives that frame no tab, so the background binds it by its document, the one that redeemed the ticket, and every later message and port of it is checked against that record.
// Any page can frame `cmdline.html`, the panel's add-on too. A copy that redeemed nothing gets nothing here.
// The tab's own line keys are never read or written, and neither kind of line stands in for the other.

import { BROWSER_MODULE_SURFACE_LINES_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import type { CmdlineOpened } from "../shared/messages/content.ts";
import { keep_chain } from "../shared/swallow.ts";
import type { LineAsker, PanelSender, PanelTab } from "./cmdline_panel.ts";
import { surface_frame_of, surface_of_frame } from "./surfaces.ts";

// `document_id` is the panel's document that asked for the line, so a record ends with that document, and with every row. `line_document` is the browser's id of the line's own document, once it redeemed `ticket`.
type LineRecord = { document_id: number; window_id: number; incognito: boolean; ticket?: string; line_document?: string };
type LineRecords = Record<string, LineRecord>;
type LiveSurface = { document_id: number; window_id: number | undefined };
// The bundled types omit `documentId`.
type LineSender = PanelSender & { documentId?: string | undefined };

export type SurfaceLineDeps = {
  session: Pick<typeof browser.storage.session, "get" | "set">;
  extension_id: string;
  // The address of `cmdline.html`, with no query and no fragment.
  page_url: string;
  new_ticket: () => string;
  // The surface's live document while surfaces are on.
  live_surface: (surface: number) => Promise<LiveSurface | undefined>;
  // The active tab of the window, undefined once the window is gone.
  active_tab: (window_id: number) => Promise<PanelTab | undefined>;
  line_data: (tab: PanelTab, mode: unknown) => Promise<CmdlineOpened>;
};

export function create_surface_line(deps: SurfaceLineDeps) {
  const read = async (): Promise<LineRecords> => {
    const stored: unknown = (await deps.session.get(BROWSER_MODULE_SURFACE_LINES_STORAGE_KEY))[BROWSER_MODULE_SURFACE_LINES_STORAGE_KEY];
    return typeof stored === "object" && stored !== null && !Array.isArray(stored) ? (stored as LineRecords) : {};
  };
  const write = (records: LineRecords): Promise<void> => deps.session.set({ [BROWSER_MODULE_SURFACE_LINES_STORAGE_KEY]: records });
  // Two redemptions of one ticket must not both find it.
  let last_change: Promise<unknown> = Promise.resolve();
  const in_turn = <T>(change: () => Promise<T>): Promise<T> => {
    const done = last_change.then(change);
    last_change = keep_chain(done);
    return done;
  };

  const is_live = async (surface: number, record: LineRecord): Promise<boolean> => {
    const live = await deps.live_surface(surface);
    return live !== undefined && live.document_id === record.document_id && live.window_id === record.window_id;
  };
  const drop_ended = async (): Promise<void> => {
    const records = await read();
    const kept: LineRecords = {};
    for (const [surface, record] of Object.entries(records)) if (await is_live(Number(surface), record)) kept[surface] = record;
    if (Object.keys(kept).length < Object.keys(records).length) await write(kept);
  };
  // The tab a line acts on: the one its window shows now. None for a window that is gone or differs in privacy.
  const tab_of = async (record: LineRecord): Promise<PanelTab | undefined> => {
    const tab = await deps.active_tab(record.window_id);
    return tab?.window_id === record.window_id && tab.incognito === record.incognito ? tab : undefined;
  };
  const is_line_page = (sender: LineSender): sender is LineSender & { documentId: string } =>
    sender.id === deps.extension_id && sender.tab === undefined && sender.url === deps.page_url && typeof sender.documentId === "string" && sender.documentId !== "";
  const record_where = async (wanted: (record: LineRecord) => boolean): Promise<{ surface: number; record: LineRecord } | undefined> => {
    const found = Object.entries(await read()).find(([, record]) => wanted(record));
    return found && { surface: Number(found[0]), record: found[1] };
  };

  return {
    // Run once a window's rows are gone, so its lines go with it.
    forget_ended: (): Promise<void> => in_turn(drop_ended),
    // The panel's page code asks before it mounts the line and hands the ticket to its own frame only. A new ticket ends the panel's line before it.
    issue: (sender: PanelSender): Promise<string | undefined> =>
      in_turn(async () => {
        const surface = sender.frameId === undefined ? undefined : surface_of_frame(sender.frameId);
        const { windowId: window_id, incognito } = sender.tab ?? {};
        if (surface === undefined || window_id === undefined) return undefined;
        const live = await deps.live_surface(surface);
        if (live === undefined || live.window_id !== window_id) return undefined;
        const ticket = deps.new_ticket();
        await write({ ...(await read()), [surface]: { document_id: live.document_id, window_id, incognito: incognito === true, ticket } });
        // After the write: a window or setting that ended meanwhile dropped the records that this put back.
        await drop_ended();
        return ticket;
      }),
    // Binds the line's document to the panel. A ticket is gone after its first try by a line page, so a frame reloaded with an old one gets nothing.
    open: async (ticket: unknown, sender: LineSender, mode: unknown): Promise<CmdlineOpened | undefined> => {
      if (typeof ticket !== "string" || !is_line_page(sender)) return undefined;
      const tab = await in_turn(async () => {
        const found = await record_where((record) => record.ticket === ticket);
        if (found === undefined) return undefined;
        const { ticket: _, ...used } = found.record;
        const context_tab = (await is_live(found.surface, found.record)) ? await tab_of(found.record) : undefined;
        await write({ ...(await read()), [found.surface]: context_tab === undefined ? used : { ...used, line_document: sender.documentId } });
        await drop_ended();
        return context_tab;
      });
      return tab && deps.line_data(tab, mode);
    },
    // Who asks, for a message or a port of a bound line. Undefined for every other sender, and once the panel, its document or its window is gone.
    asker_of: async (sender: LineSender): Promise<LineAsker | undefined> => {
      if (!is_line_page(sender)) return undefined;
      const found = await record_where((record) => record.line_document === sender.documentId);
      if (found === undefined || !(await is_live(found.surface, found.record))) return undefined;
      const tab = await tab_of(found.record);
      return tab && { kind: "surface", tab_id: tab.tab_id, frame_id: surface_frame_of(found.surface), window_id: tab.window_id, incognito: tab.incognito, from_addon: true };
    },
    // Whether the panel of this frame id has a bound line now.
    is_opener: async (frame_id: number): Promise<boolean> => {
      const surface = surface_of_frame(frame_id);
      const record = surface === undefined ? undefined : (await read())[surface];
      return record?.line_document !== undefined && (await is_live(surface!, record));
    },
  };
}

export type SurfaceLine = ReturnType<typeof create_surface_line>;
