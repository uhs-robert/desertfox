// Every `storage.local` key the background owns. The compiled keymap key lives in `shared/prefix_tree.ts`, the theme and user CSS keys in `shared/theme/apply.ts`.

// The raw files and the config the last `config.reload` or import built from them. `FILES_CONFIG_STORAGE_KEY`, defined in `shared/storage_watch.ts` because a reload ends with a write of it.
export { FILES_CONFIG_STORAGE_KEY } from "../storage_watch.ts";

// The raw file text that config was built from, with its folder label, so an import can rebuild it with its own files on top.
// A key of its own, written in the same `set` as the config: the pages read the config at every redraw and need none of the text.
export const FILES_SOURCE_STORAGE_KEY = "desertfox_files_source";

// The host start waiting on the user's choice (`HostStartPending`), and the folder digest the user chose to keep the browser copy over. See `host_start.ts`.
export const HOST_START_PENDING_STORAGE_KEY = "desertfox_host_start_pending";
export const HOST_START_KEPT_STORAGE_KEY = "desertfox_host_start_kept";
// The digest of the folder files the browser copy last took from the host (a start, Use the folder or `config.reload`). A browser copy that still matches it holds no browser change.
export const HOST_START_APPLIED_STORAGE_KEY = "desertfox_host_start_applied";

// Present while the browser copy of settings.toml holds a setting the native host has not written to the folder yet (`settings_file.ts`).
export const SETTINGS_FILE_UNSYNCED_STORAGE_KEY = "desertfox_settings_file_unsynced";

// Strings for the help page: config, keymap and shortcut slot problems from the last load.
export const WARNINGS_STORAGE_KEY = "desertfox_warnings";

// Where the config came from and the settings in force: `CONFIG_STATUS_STORAGE_KEY`, defined in `shared/storage_watch.ts` for the pages that follow it.
export { CONFIG_STATUS_STORAGE_KEY } from "../storage_watch.ts";

// The theme name the desktop last pushed over the bridge. `theme = "desktop"` follows it. Local storage, so it stays on this machine and survives a restart.
export const DESKTOP_THEME_STORAGE_KEY = "desertfox_desktop_theme";

// True in `storage.session` while the bridge port is up and the host has sent its ready message. The bridge clears it when the port drops and at every background start, so the popup's host dot never outlives the host.
export const HOST_CONNECTED_STORAGE_KEY = "desertfox_host_connected";

// What the host updater remembers (`host_update.ts`): the last attempt, the version whose failure showed its toast, a blocked version and the notice shown.
export const HOST_UPDATE_STORAGE_KEY = "desertfox_host_update";

// The needed module level of the last notice that the browser module is too old (`browser_module_notice.ts`), so each needed level shows the notice once per profile.
export const MODULE_NOTICE_STORAGE_KEY = "desertfox_module_notice";

// True once a Firefox page key without the native host showed the notice that the host opens the page in one key.
export const FIREFOX_PAGE_NOTICE_STORAGE_KEY = "desertfox_firefox_page_notice";

// Setting name to the value a saved browser edit gave it: a consent setting (`:set`), or a value an older version saved that the start has not moved into settings.toml (`saved_fold.ts`). Global, private windows included.
export const SAVED_SETTINGS_STORAGE_KEY = "desertfox_saved_settings";

// True once a start rewrote autoconfig.toml with the key edits alone, which drops the settings an older version mirrored there (`rewrite_old_mirror` in `config_start.ts`).
export const AUTOCONFIG_KEY_EDITS_ONLY_STORAGE_KEY = "desertfox_autoconfig_key_edits_only";

// Mode to key sequence to command text, the key edits the settings page saved (`edit_layers.ts`). Global, private windows included.
export const KEYMAP_EDITS_STORAGE_KEY = "desertfox_keymap_edits";

// Engines and key letters older versions of the settings page added in the browser that the start could not move into the page's files yet (`edit_layers.ts`, `engine_layer_move.ts`). Global, private windows included.
export const ENGINE_EDITS_STORAGE_KEY = "desertfox_engine_edits";

// Command aliases the settings page added (`edit_layers.ts`): alias name to command id. Global, private windows included.
export const ALIAS_EDITS_STORAGE_KEY = "desertfox_alias_edits";

// The config the files build gives with the engines and aliases layers built in, written with each publish. `null` when both are empty, then the files config in force is the one stored under `FILES_CONFIG_STORAGE_KEY`. Pages read the config themselves, so they follow this one.
export const LAYERED_CONFIG_STORAGE_KEY = "desertfox_layered_config";

// Setting name to the value `:set --temp` gave it, in `storage.session`: a browser restart clears it. Global, private windows included.
export const TEMP_SETTINGS_STORAGE_KEY = "desertfox_temp_settings";

// The notes of this start's fold of the saved settings into settings.toml (`saved_fold.ts`), in `storage.session`: what moved, and what stays saved and why. Every publish adds them to the warnings, and every start writes them again.
export const SAVED_FOLD_NOTES_STORAGE_KEY = "desertfox_saved_fold_notes";

// Theme name to the theme a base16 import made (`edit_layers.ts`): `{ dark, light }` with every role filled. Global, private windows included.
export const THEME_EDITS_STORAGE_KEY = "desertfox_imported_themes";

// Slot name to the invocations its chord runs. `commands.onCommand` reads it, because the background can restart.
export const SLOT_TABLE_STORAGE_KEY = "desertfox_slot_table";

// Set by `config.reload` just before the reload, cleared by the next startup.
export const RELOAD_PENDING_STORAGE_KEY = "desertfox_reload_pending";

// What the startup found in open tabs after a reload. The key test reads it.
export const REINJECT_REPORT_STORAGE_KEY = "desertfox_reinject_report";

// Prefix of one key per tab: the mode its content script last reported. Removed when the tab closes.
export const TAB_MODE_STORAGE_PREFIX = "desertfox_tab_mode_";

// The last bundle injections with their times. The key test reads it.
export const BUNDLE_LOADS_STORAGE_KEY = "desertfox_bundle_loads";

// The last command round trips and hint builds with their times, in `storage.session`. `debug.perf` summarizes them.
export const TIMINGS_STORAGE_KEY = "desertfox_timings";

// The command line history, oldest first. Capped, and never filled from a private window or a page of another add-on.
export const CMDLINE_HISTORY_STORAGE_KEY = "desertfox_cmdline_history";

// Prefix of one `storage.session` key per command line ticket, holding the tab it was issued for. Removed when used.
export const CMDLINE_TICKET_STORAGE_PREFIX = "desertfox_cmdline_ticket_";

// Prefix of one `storage.session` key per tab, holding the last ticket issued for it. Only that ticket may mark the tab's opener. Removed when the tab closes.
export const CMDLINE_LATEST_TICKET_STORAGE_PREFIX = "desertfox_cmdline_latest_ticket_";

// Prefix of one `storage.session` key per tab whose command line redeemed a ticket. The value is the frame id of the line that redeemed it, and only that frame is an opener. Removed when the tab closes or navigates.
export const CMDLINE_OPENER_STORAGE_PREFIX = "desertfox_cmdline_opener_";

// Prefix of one `storage.session` key per tab whose last command line opened over a page of another add-on. The value is that line's frame id, as of the opener. It stays through a navigation, so a line of that page whose record arrives late is still known. Removed by the next line and when the tab closes.
export const CMDLINE_ADDON_LINE_STORAGE_PREFIX = "desertfox_cmdline_addon_line_";

// A `storage.session` key: the command line panel the background last asked the browser module to open over a locked page (`background/cmdline_panel.ts`). Replaced by the next one, removed when its tab closes.
export const CMDLINE_PANEL_STORAGE_KEY = "desertfox_cmdline_panel";

// Prefix of one `storage.session` key per window, holding the id of the tab the user was on before the current one. The `#` of a tab row. Removed when that tab or the window closes.
export const PREVIOUS_TAB_STORAGE_PREFIX = "desertfox_previous_tab_";

// The last closes that took several tabs at once, oldest first, in `storage.session`: `[{ id, started_at, ended_at?, urls }]`. `u` reopens the newest one whole. Only `background/close_batches.ts` reads and writes it. A private window never reaches it.
export const CLOSE_BATCHES_STORAGE_KEY = "desertfox_close_batches";
// The tabs each `u` reopened, in `storage.session`: `{ epoch, records: [[{ id, window_id, url }]] }`, oldest record first. `<C-r>` closes the newest
// record again. Only `background/close_batches.ts` reads and writes it. Private tabs never reach it.
export const CLOSE_REDO_STORAGE_KEY = "desertfox_close_redo";

// The tab the user was on before the current one across every window, in `storage.session`: `{ focused_window_id, normal: { current, previous }, private: { current, previous } }`. `tab.alternate_any_window` reads it. A closed tab drops out.
export const LAST_USED_TAB_STORAGE_KEY = "desertfox_last_used_tab";

// The zoom level `site_zoom.ts` set on each host this browser session, `{ [host]: level }`, in `storage.session`. The private windows have a key of their own, cleared when the last private window closes.
export const SITE_ZOOM_STORAGE_KEY = "desertfox_site_zoom";
export const SITE_ZOOM_PRIVATE_STORAGE_KEY = "desertfox_private_site_zoom";

// The ids of the windows in the order they were last focused, newest first, in `storage.session`. `tab.attach` with no window reads it.
export const WINDOW_FOCUS_STORAGE_KEY = "desertfox_window_focus";

// The last repeatable request in `storage.session`, for `.`. A private window has a slot of its own, so a private command never repeats in a normal window.
export const REPEAT_STORAGE_KEY = "desertfox_last_repeat";
export const REPEAT_PRIVATE_STORAGE_KEY = "desertfox_last_repeat_private";

// Prefix of one `storage.local` key per register, holding its value (text or a list of invocations). Only `register_store.ts` reads and writes it. A private window never reaches it.
export const REGISTER_STORAGE_PREFIX = "desertfox_register_";

// The unnamed register of the normal windows, in `storage.session`: the last yank, with no copy on disk. An add-on's page never fills it. Only `register_store.ts` reads and writes it. A private window never reaches it.
export const UNNAMED_REGISTER_STORAGE_KEY = "desertfox_unnamed_register";

// Prefix of one `storage.session` key per register that holds text from another add-on's page. The value hides the one on disk until Firefox closes. Only `register_store.ts` reads and writes it. A private window never reaches it.
export const REGISTER_MEMORY_STORAGE_PREFIX = "desertfox_memory_register_";

// The unnamed registers of other add-ons' pages, panels and popups in `storage.session`: an object that maps an add-on's origin to its text. A yank of a page that is no add-on's empties it, so a paste in an add-on gives the newest yank. The private windows have a key of their own, which goes with the last private window. Only `register_store.ts` reads and writes them.
export const ADDON_UNNAMED_REGISTERS_STORAGE_KEY = "desertfox_addon_unnamed_registers";
export const ADDON_UNNAMED_REGISTERS_PRIVATE_STORAGE_KEY = "desertfox_private_addon_unnamed_registers";

// The register last written to the clipboard, in `storage.session`: its text, kind and block width, which the clipboard itself cannot hold. It stands for the clipboard register while the clipboard still holds that text. Only `register_store.ts` reads and writes it.
export const CLIPBOARD_REGISTER_STORAGE_KEY = "desertfox_clipboard_register";

// Prefix of one `storage.session` key per register of the private windows. Cleared when the last private window closes.
export const REGISTER_PRIVATE_STORAGE_PREFIX = "desertfox_private_register_";

// The saved tab sessions: `{ version: 1, sessions: { [name]: { saved_at, tabs } } }`. Only `session_store.ts` reads and writes it. Never read from a private window.
export const SESSIONS_STORAGE_KEY = "desertfox_sessions";

// The workspace names: `{ v: 1, workspaces: [{ id, name }] }` in creation order. The tabs and windows hold only ids, in `sessions` values. Only `background/workspace_browser.ts` reads and writes it. A private window never reaches it.
export const WORKSPACES_STORAGE_KEY = "desertfox_workspaces";

// Window id to the workspace ids that window held at its last reconcile, in `storage.session`, so a tab close can end a workspace. Removed when the window closes.
export const WORKSPACE_SEEN_STORAGE_KEY = "desertfox_workspace_seen";

// Tab id to `{ workspace, to, move }` for every tab a workspace move plans to send to another window: the workspace it gets there, the window id and the id of the move. Written before the first move call. An older build left out `move`, or wrote the workspace id alone. It sits in `storage.session`, so the attach keeps the tag. The attach event of a tab drops the entry it read after the shared reconcile. The end of the move drops the entries of tabs that never arrived. The record survives a restart of the background but not of the browser.
export const WORKSPACE_MOVING_STORAGE_KEY = "desertfox_workspace_moving";

// Set while the user has turned DesertFox off from the toolbar or its shortcut. Absent means on, so a profile from before the switch stays on. Only the background writes it.
export const DISABLED_STORAGE_KEY = "desertfox_disabled";

// Tab id to the time (ms) of the pick that waits for its devtools page, in `storage.session`. One pick per tab: a newer one replaces it. Dropped after 60 s, on navigation and when the tab closes.
export const INSPECT_PENDING_STORAGE_KEY = "desertfox_inspect_pending";

// The local marks: `{ v: 1, pages: { [url without hash]: { at, marks: { [key]: [x, y] } } } }`. Only `mark_store.ts` reads and writes it. A private window never reaches it.
export const MARK_STORAGE_KEY = "desertfox_marks";

// The same shape for the private windows, in `storage.session`. Cleared when the last private window closes.
export const MARK_PRIVATE_STORAGE_KEY = "desertfox_private_marks";

// The jump lists of the normal windows, in `storage.session`: `{ v: 1, windows: { [window id]: { entries, cursor } } }`. Only `jump_store.ts` reads and writes it. A browser restart clears it, as it renumbers the windows.
export const JUMP_STORAGE_KEY = "desertfox_jumps";

// The same shape for the private windows. Cleared when the last private window closes.
export const JUMP_PRIVATE_STORAGE_KEY = "desertfox_private_jumps";

// The macro being recorded, `{ register, steps, from_addon? }`, in `storage.session`. Absent means no recording. A private window has a key of its own, so a private recording never shows in or reaches a normal window. Only `macro_recorder.ts` reads and writes them.
export const MACRO_RECORDING_STORAGE_KEY = "desertfox_macro_recording";
export const MACRO_RECORDING_PRIVATE_STORAGE_KEY = "desertfox_private_macro_recording";

// The register `@@` plays, a one-letter string in `storage.session`, with a key of its own for the private windows. Only `macro_last_played.ts` reads and writes them.
export const MACRO_LAST_PLAYED_STORAGE_KEY = "desertfox_macro_last_played";
export const MACRO_LAST_PLAYED_PRIVATE_STORAGE_KEY = "desertfox_private_macro_last_played";
// The quickmarks added with `M`: `{ [key]: url }`, laid over the config table. Only `quickmark_store.ts` reads and writes it. A private window reads it but never writes it.
export const QUICKMARK_STORAGE_KEY = "desertfox_quickmarks";

// The same shape for the private windows, in `storage.session`. Cleared when the last private window closes.
export const QUICKMARK_PRIVATE_STORAGE_KEY = "desertfox_private_quickmarks";

// The anchor and cursor tab ids of the strip's tab range of one window, in `storage.session`.
export const TAB_VISUAL_STORAGE_PREFIX = "desertfox_tab_visual_";

// The frames of a tab that are in media mode, and the video that `;M` pinned, in `storage.session`. See `tab_media.ts`.
export const TAB_MEDIA_STORAGE_PREFIX = "desertfox_tab_media_";
// The frames of a tab that are in item mode, in `storage.session`. See `tab_item.ts`.
export const TAB_ITEM_STORAGE_PREFIX = "desertfox_tab_item_";
// The mark that a tab's load began in item mode, `{ at, kept? }`, in `storage.session`. See `tab_item.ts`.
export const ITEM_RESUME_STORAGE_PREFIX = "desertfox_item_resume_";
// The last mode the top frame of a tab reported and a counter of its changes, in `storage.session`. See `create_media_discovery`.
export const TAB_MEDIA_TOP_STORAGE_PREFIX = "desertfox_tab_media_top_";

// The cross-frame hint session of a tab, in `storage.session`. See `hint_frames.ts`.
export const HINT_FRAMES_STORAGE_PREFIX = "desertfox_hint_frames_";

// The session of hints over Firefox's own UI, in `storage.session`. See `background/chrome_hints.ts`.
export const CHROME_HINTS_STORAGE_KEY = "desertfox_chrome_hints";
// The open external-editor jobs, `{ [job]: { job, tab_id, token, frame_id, is_private, orphaned? } }`, in `storage.session`, so a restarted background resumes collecting. See `external_editor.ts`.
export const EDITOR_JOBS_STORAGE_KEY = "desertfox_editor_jobs";

// Prefix of one `storage.session` key per tab whose command line draws in the top frame for a subframe. The value is that subframe's id, and a command run from the line acts there. Replaced by the next line, removed when the tab closes or the frame navigates.
export const CMDLINE_TARGET_STORAGE_PREFIX = "desertfox_cmdline_target_";

// The font names the font settings offer (`font_names.ts`): `{ host, names }`, the last answer of the host's `list_fonts` and the names in use, which are the host list when the host answers and the probe list otherwise. A cache that refills when absent or malformed.
export const FONT_NAMES_STORAGE_KEY = "desertfox_font_names";

// The browser module channel in `storage.session` (`browser_module_protocol.ts`). The extension writes the state and the status, the module writes the hello.
export const BROWSER_MODULE_STATE_STORAGE_KEY = "desertfox_browser_module_state";
export const BROWSER_MODULE_HELLO_STORAGE_KEY = "desertfox_browser_module_hello";
export const BROWSER_MODULE_STATUS_STORAGE_KEY = "desertfox_browser_module_status";
// The two message lists of the channel (`browser_module_protocol.ts`). Each has one writer: chrome writes the first, the extension the second.
export const BROWSER_MODULE_FROM_MODULE_STORAGE_KEY = "desertfox_browser_module_from_module";
export const BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY = "desertfox_browser_module_from_extension";
// The snapshots of read-only data for the in-page DesertFox on locked pages, one key per part, and the locked tabs it runs in (`background/browser_module_rpc.ts`). The extension writes all of them.
export const BROWSER_MODULE_SNAPSHOT_KEYMAP_STORAGE_KEY = "desertfox_browser_module_snapshot_keymap";
export const BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY = "desertfox_browser_module_snapshot_config";
export const BROWSER_MODULE_SNAPSHOT_THEME_STORAGE_KEY = "desertfox_browser_module_snapshot_theme";
export const BROWSER_MODULE_SNAPSHOT_WHICH_KEY_STORAGE_KEY = "desertfox_browser_module_snapshot_which_key";
export const BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY = "desertfox_browser_module_locked_tabs";
// In `storage.session`: one warning line per snapshot part dropped over its cap. Only `background/browser_module_rpc.ts` writes it. The help page, the toolbar popup, the issue report and the reload messages (`background/reload_warnings.ts`) show it after the config warnings (WARNINGS_STORAGE_KEY), whose list the config store replaces whole at each publish.
export const BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY = "desertfox_browser_module_snapshot_warnings";

type StorageRead = Pick<typeof browser.storage.local, "get">;
// Every warning the user sees: the config's own list, then the lines for snapshot parts dropped over their cap.
export async function read_warnings(storage: { local: StorageRead; session: StorageRead }): Promise<string[]> {
  const [local, session] = await Promise.all([storage.local.get(WARNINGS_STORAGE_KEY), storage.session.get(BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY)]);
  return [...((local[WARNINGS_STORAGE_KEY] as string[] | undefined) ?? []), ...((session[BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY] as string[] | undefined) ?? [])];
}
// The sidebar panels and popups of other add-ons where the in-page DesertFox runs (`background/surfaces.ts`): surface id to `{ kind?, document_id?, window_id?, left }`, and no address or text. Dropped when a setting or the module goes off and when the window closes.
export const BROWSER_MODULE_SURFACES_STORAGE_KEY = "desertfox_browser_module_surfaces";
// The AI chatbot's page of each window (`background/chat_page.ts`): the browser's id to `{ document_id, window_id, is_private }`, and no address or text. Dropped when the background starts and when the window closes.
export const BROWSER_MODULE_CHAT_PAGES_STORAGE_KEY = "desertfox_browser_module_chat_pages";
// Whether the desktop notice for the chatbot's page without the module went out in this Firefox session.
export const BROWSER_MODULE_CHAT_NOTICE_STORAGE_KEY = "desertfox_browser_module_chat_notice";
// The vim session of a history or bookmarks search box (`background/vim_field.ts`), in `storage.session`: at most one record, with the box's text, its undo history and the last answer. Dropped when the session ends, its window closes, the last private window closes, the setting goes off, or after 10 minutes with no key.
export const VIM_FIELD_STORAGE_KEY = "desertfox_vim_field";
