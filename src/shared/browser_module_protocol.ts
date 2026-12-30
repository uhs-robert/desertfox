// The channel between the extension and the browser module, an optional script that Firefox loads with browser privileges (see docs/design/host.md, "Browser module").
// The extension writes the state and reads the hello, both in its own `storage.session`. The module is a thin executor: it receives only typed rows (a fixed command id with checked args) and never code, selectors or URLs.
// The module file holds a copy of the names and the version, and a test keeps the copy equal to this file.

import { best_effort } from "./swallow.ts";
import { copied_chars_text } from "./ui/plain_notice.ts";
import { MODES, VIM_BADGE_MODES } from "./command.ts";
import type { BadgeMode, Mode, VimBadgeMode } from "./command.ts";
import type { ContentRequests } from "./messages/map.ts";
import type { ToastKind } from "./messages/tab.ts";
import { BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, BROWSER_MODULE_SNAPSHOT_KEYMAP_STORAGE_KEY, BROWSER_MODULE_SNAPSHOT_THEME_STORAGE_KEY, BROWSER_MODULE_SNAPSHOT_WHICH_KEY_STORAGE_KEY } from "./config/storage_keys.ts";
import { BROWSER_BAR_BORDERS, BROWSER_BAR_LOOKS, BROWSER_BAR_MODE_STYLES, BROWSER_BAR_WIDGETS } from "./browser_bar_lists.ts";
import { MODULE_FIREFOX_PAGES } from "./firefox_pages.ts";
import type { WhichKeyBorder } from "./config.ts";
import { about_pattern_of } from "./match_pattern.ts";
import { MARK_ADD_KEY, MARK_JUMP_KEY } from "./mark_names.ts";
import { clock } from "./media.ts";
import { GRAB_STEPS_PX } from "./grab_steps.ts";
import { BUNDLE_NAMES } from "./bundles.ts";
import { UI_STYLE_NAMES } from "./ui_style_names.ts";
import type { UiStyleName } from "./ui_style_names.ts";
import { is_window_chord } from "./keys/window_chord.ts";
import { MODULE_FEATURES } from "./browser_module_levels.ts";
import type { HelloFeature, ModulePart } from "./browser_module_levels.ts";

// The major version. It moves only for a breaking change, and a different value means the module claims nothing. Anything added later is an optional field that validators ignore when they do not know it.
export const BROWSER_MODULE_PROTOCOL_VERSION = 1;

// The three keys sit in `config/storage_keys.ts` with the others: the state (the extension writes it while the setting is on, the module reads it), the hello (the module writes it, the extension reads it) and the status (what became of the last hello, for the settings page). The module also writes the from-module message list, below. These two are all that the module sends.
export { BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY, BROWSER_MODULE_STATUS_STORAGE_KEY } from "./config/storage_keys.ts";

// The most plain JSON a keymap may inflate to (4 MiB, written as a plain literal: the module bundle step of tools/build_browser_module.ts keeps an unused `4 * 1024 * 1024` in desertfox-commands.js and drops the literal). The cap on the encoded text alone lets a gzip bomb fill a locked page's memory, so the reader stops here and the writer drops a keymap over it.
export const MAX_KEYMAP_DECODED_BYTES = 4_194_304;
export const MAX_KEY_ROWS = 32;
// The rows of the strip's range table (`tab_range_keys`). It holds every action key and a row per container key, so it outgrew MAX_KEY_ROWS. A module reads this many when its hello says `strip_range_rows`.
export const MAX_TAB_RANGE_ROWS = 64;
export const MAX_STATE_TABS = 1024;
export const MAX_KEY_CHARS = 24;
export const MAX_HELLO_BYTES = 1024;
export const MAX_MESSAGES = 16;
export const MAX_MESSAGE_LIST_BYTES = 4096;
export const MAX_MESSAGE_ID_CHARS = 32;
export const MAX_ERROR_CHARS = 120;
export const MAX_MODULE_VERSION_CHARS = 32;
// The status bar's per-tab fields. They are sized to stay small beside the key rows: a tab with every field set adds under 300 bytes.
export const MAX_PENDING_KEYS = 8;
export const MAX_PENDING_TOKEN_CHARS = 16;
export const MAX_SITE_LABEL_CHARS = 24;
export const MAX_COUNT = 999999;
// The most a typed count takes in caret, visual and item modes (the media mode takes MAX_COUNT). A replayed step takes no more.
export const MAX_MODE_KEY_COUNT = 99;
// The extension reads the hello at most this often.
export const HELLO_MIN_INTERVAL_MS = 1000;
// The extension reads the module's message list at most this often. It is short because a call the module starts, such as a key on a locked page, must not wait a second. The list is capped, so a read is cheap.
export const MESSAGE_MIN_GAP_MS = 50;

// `text` is any string. The kind's `max_bytes` bounds it.
// `optional_int` is a whole number or absent, so a kind row can grow an arg an older sender leaves out. `optional_text` is text or absent, for the same reason.
// `firefox_page` is a name from MODULE_FIREFOX_PAGES. `optional_open_where` is absent, "tab" or "here".
// `module_notice` is an id from MODULE_NOTICES. `notice_count` is absent or a whole number from 0 to MAX_NOTICE_COUNT. `notice_counts` is absent or a list of at most MAX_NOTICE_COUNTS such numbers.
type ArgKind = "module_notice" | "notice_count" | "notice_counts" | "media_action" | "media_value" | "int" | "optional_int" | "optional_text" | "number" | "axis" | "text" | "step" | "region" | "sidebar_panel" | "addon_id" | "chat_prompt" | "chat_text" | "document_uuid" | "bundle" | "direction" | "focus_direction" | "resize_axis" | "page_hint_action" | "page_hint_filter" | "devtools_keys" | "devtools_visual_keys" | "firefox_page" | "optional_open_where" | "move_direction" | "module_mode" | "start_mode" | "visual_mode" | "macro_mode" | "field_direction" | "heading_direction" | "align_position" | "position_op" | "mark_add_key" | "mark_jump_key" | "jump_direction" | "zoom_step" | "zoom_times" | "history_steps" | "vim_field_place" | "vim_field_op" | "vim_field_keys" | "vim_field_text";

// The page keys of `desertfox-page-keys.js`: the values of the direction and position args, as the registry's params list them.
export const FIELD_DIRECTIONS = ["next", "prev"] as const;
export const HEADING_DIRECTIONS = ["next", "prev", "first", "last", "next_block", "prev_block"] as const;
export const ALIGN_POSITIONS = ["top", "center", "bottom"] as const;

// What a `page_position` request asks of the extension's mark and jump stores. `mark.next` and `mark.prev` are `]'` and `['`, `jump.older` and `jump.newer` are `<C-o>` and `<C-i>`.
export const POSITION_OPS = ["mark.set", "mark.jump", "mark.next", "mark.prev", "jump.push", "jump.older", "jump.newer"] as const;
export type PositionOp = (typeof POSITION_OPS)[number];
// The scroll offset of a page in pixels, and the most marks or jumps one request steps. The extension refuses a request past either.
export const MAX_POSITION_PIXELS = 10_000_000;
export const MAX_POSITION_STEPS = 1000;

export const PANE_REGIONS = ["sidebar", "page", "split", "devtools"] as const;
// The panels of Firefox's own sidebar that a request may name. The module holds the id of each.
export const SIDEBAR_PANELS = ["bookmarks", "history", "synced_tabs", "open_tabs", "ai_chat"] as const;
// An add-on id as Mozilla allows it: a brace GUID or `name@domain`. The request carries this id and never a Firefox panel id, and the module finds the panel by scanning for it.
export const MAX_ADDON_ID_CHARS = 128;
export const ADDON_ID_PATTERN = "^(\\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\\}|[A-Za-z0-9._-]*@[A-Za-z0-9._-]+)$";
export const is_addon_id = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_ADDON_ID_CHARS && new RegExp(ADDON_ID_PATTERN).test(value);
// The id Firefox gives a document (`documentId` of a message's sender), a lowercase or uppercase UUID.
export const DOCUMENT_UUID_PATTERN = "^[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$";
// The prompts of Firefox's own chatbot menu that a request may name. The module looks each up in Firefox's list, so a prompt the user edited is not reachable.
export const CHAT_PROMPTS = ["summarize", "explain", "quiz", "proofread"] as const;
// The prompt a key takes when it names none.
export const DEFAULT_CHAT_PROMPT = "explain";
// The most selected characters one ask carries. The extension refuses a longer selection, and the module checks again.
export const MAX_CHAT_TEXT_CHARS = 8192;
// What `chat_page.find` answers for a document that is not the chatbot's. The module's copy is in browser_module/desertfox-chat-page.js, which test/browser_module/chat_page.test.ts keeps equal.
export const CHAT_PAGE_NOT_THE_CHAT = "This is not the AI chatbot's page";
// What the module says when it refuses an ask from its own visual mode, in the order of CHAT_REFUSALS in browser_module/desertfox-panes.js, which test/browser_module/core.test.ts keeps equal. The last one stands for any other refusal.
export const CHAT_REFUSAL_TEXTS: readonly string[] = [
  "The chatbot is still starting",
  "The chatbot is off in Firefox",
  "Choose a chatbot in Firefox first",
  "Not supported in this Firefox version",
  "Asking the chatbot is off in private windows",
  "Asking the chatbot is off in a Smart Window",
  "Firefox does not offer that prompt",
  "Firefox took too long to list its prompts",
  "The window or the chatbot changed while the prompt loaded",
  "Firefox could not ask the chatbot",
  "Select some text first",
  "The chatbot could not be asked here",
];
// Plain text with line breaks as "\n" and no other control or format character.
export const is_chat_text = (value: unknown): value is string => typeof value === "string" && value.length > 0 && [...value].length <= MAX_CHAT_TEXT_CHARS && !/[\p{Cc}\p{Cf}]/u.test(value.replaceAll("\n", ""));
export const MAX_RESIZE_STEPS = 20;
// What `pane.resize_focused` changes. Width is the border at the pane's side, and the height of a bottom dock that has none.
export const PANE_RESIZE_AXES = ["width", "height"] as const;
// `pane.focus_direction`, the one a module from before `pane.focus_toward` takes. In that module down only reaches DevTools docked at the bottom, and only from the page.
export const PANE_DIRECTIONS = ["left", "right", "down"] as const;
export const PANE_FOCUS_DIRECTIONS = ["left", "right", "up", "down"] as const;
// Where `pane.move` sends what has the focus. Down only docks DevTools at the bottom.
export const PANE_MOVE_DIRECTIONS = ["left", "right", "down"] as const;
// What a pick does in a hint session on one of Firefox's own pages: click or focus the target, or, for a link to a web address only, open it in a tab, a background tab or a new window, or copy it. The module reads the address itself, so none crosses the channel: a copy keeps the pick in the module, and the extension asks for it once with `page_links.read`.
// `window` is a module with the `hint_links` feature (`MODULE_FEATURES`) only, `focus` a module with `hint_filters`, and `hover`, `double_click` and `download` a module with `hint_states`, and `copy_text`, `copy_html`, `copy_selector` and `copy_image` a module with `hint_texts`, and `caret` and `visual` a module with `visual_hints` and `visual_mode`. Those two take the `prose` filter only, and the module starts its own caret or visual mode on the picked element, so no text crosses.
// `grab` is a module with `hint_grab`. It goes with `draggable` to pick the source and then with `drop` to pick where it goes. Only the target pick waits for the user's Enter, and nothing of either element crosses.
// `grab_move` is a module with `hint_grab_move`. Its pick holds the source, and the module's grab mode then moves it with h j k l and drops it on the user's Enter. A module with `hint_grab_move` also takes the source filters of GRAB_SOURCE_FILTERS for `grab` and `grab_move`.
// `item` is a module with `item_mode`. It goes with `lists`, whose targets are the lists of the module's own row table, and a pick starts item mode on the picked list (`mode.item`). One list starts at once.
// The four copy actions of `hint_texts` carry no text or pixels: the module copies the target's text, markup, selector or picture into the clipboard itself, and nothing of it crosses the channel or fills a register.
export const PAGE_HINT_ACTIONS = ["follow", "tab", "background", "yank", "window", "focus", "hover", "double_click", "download", "copy_text", "copy_html", "copy_selector", "copy_image", "caret", "visual", "inspect", "grab", "media_mode", "grab_move", "item", "context_menu"] as const;
// The module's word after its own timeout on `context_menu.open`: the event may have fired, so the extension never falls back on it. The module file holds its own copy, and `test/browser_module/context_menu.test.ts` fails when the two differ.
export const CONTEXT_MENU_UNCONFIRMED = "The frame did not confirm";
export type PageHintAction = (typeof PAGE_HINT_ACTIONS)[number];
// The targets of a session besides the action's own: only links, or only images (an image's own address). `links` with `follow` clicks a link and no other control.
// The rest need `hf`. The module holds the selector of each name, so a request never carries one. `buttons`, `every`, `prose` and `inputs` go with `follow`. `inputs`, `scrollable`, `headings` and `swipeable` (scroll boxes and carousels) go with `focus`. `frames` needs `hint_frames` and goes with `focus`, `hover` and `yank` only, and with `inspect` for a module that also has `hint_inspect`. `media` needs `hint_media` and goes with `follow` (play or pause) and `yank`, and with `media_mode` (`;M`) for a module that also has `hint_media_mode`. `draggable` and `drop` need `hint_grab` and go with `grab` only. `lists` needs `item_mode` and goes with `item` only.
export const PAGE_HINT_FILTERS = ["links", "images", "buttons", "every", "prose", "inputs", "scrollable", "headings", "swipeable", "frames", "media", "draggable", "drop", "lists"] as const;
export type PageHintFilter = (typeof PAGE_HINT_FILTERS)[number];
// What a grab starts from, as the web's `;g` and `;G` variants label it. A link is no grab source, as on the web.
export const GRAB_SOURCE_FILTERS = ["draggable", "buttons", "every", "prose", "inputs", "images", "media"] as const satisfies readonly PageHintFilter[];
// `page_links.read` scope of the addresses a session of copy picks kept: this prefix and the session's number. The module hands them over once.
export const PICKED_LINKS_SCOPE = "picked:";
// Where the module opens a Firefox page: a tab after the one that asked, or that tab itself.
export const FIREFOX_PAGE_WHERE = ["tab", "here"] as const;
// The modes the module reports for a locked tab, for the status bar's badge. `normal` ends the report.
export const VISUAL_REPORT_MODES = ["normal", "caret", "visual", "visual_line", "item", "item_visual"] as const;
export type VisualReportMode = (typeof VISUAL_REPORT_MODES)[number];
// The modes whose keys a macro records and replays on a locked page (`macro.mode_step`, `macro.mode_replay_step`): the modes the module runs itself with keys of its own.
export const MACRO_MODES = ["caret", "visual", "visual_line", "item", "item_visual", "media"] as const;
export type MacroMode = (typeof MACRO_MODES)[number];
// The module's answer to a `macro.mode_replay_step` whose modes no feature of the module replays (one that failed to start, or a mode a newer extension sends). The extension then leaves the step to the router, which stops the replay with "needs a page DesertFox runs on".
export const MODE_REPLAY_NOT_HERE = "No mode of the module replays the step";
// The notices the module may ask the extension to show (`notice.show`), each a toast kind and a template of the one count `n`. The extension builds the text, so no page text, address or title crosses. A template gives undefined for a count it cannot show, and the extension then shows nothing.
// A web page's yank shows the copied text. The module's shows only the count, so the copied text never leaves chrome.
// The ids alone, so a bundle that checks a message's shape (the locked page shim) carries no notice text. MODULE_NOTICES gives each its text.
export const MODULE_NOTICE_IDS = ["copied_chars", "media_playing", "media_paused", "media_speed", "media_volume", "media_volume_muted", "media_seek", "media_pip_on", "media_pip_off", "media_fullscreen_on", "media_fullscreen_off", "media_none", "media_no_video", "media_play_blocked", "media_pip_refused", "media_fullscreen_refused", "media_failed", "media_no_next", "media_no_previous", "media_count_refused", "grab_dropped", "grab_ignored", "media_muted", "media_unmuted", "media_loop_on", "media_loop_off", "media_captions_on", "media_captions_off", "media_no_captions", "media_frame", "media_no_quality", "media_mode_on", "media_info", "grab_keys", "grab_step", "grab_step_range", "item_not_here", "item_no_link", "item_range_refused", "pane_none_left", "pane_none_right", "pane_none_up", "pane_none_down", "pane_stayed", "page_no_next", "page_no_previous", "chat_too_long", "chat_refused"] as const;
export type ModuleNoticeId = (typeof MODULE_NOTICE_IDS)[number];
const is_notice_id = (value: unknown): value is ModuleNoticeId => (MODULE_NOTICE_IDS as readonly unknown[]).includes(value);
// The info line of the media mode. `n` is the position in whole seconds, and `more` is [length in whole seconds or 0 for a live stream, speed in hundredths, volume in percent, flags (1 muted, 2 loop, 4 paused), players]. Only the first player's numbers cross, and the line says the count of players as the web page's line does.
const media_info_text = (n: number | undefined, more: readonly number[] | undefined): string | undefined => {
  if (n === undefined || more?.length !== 5) return undefined;
  const [length, speed, volume, flags, players] = more as [number, number, number, number, number];
  if (flags > 7) return undefined;
  const parts = [length > 0 ? `${clock(n)} of ${clock(length)}` : clock(n), `${speed / 100}x`, `volume ${volume}%${flags & 1 ? ", muted" : ""}`, ...(flags & 2 ? ["loop"] : []), ...(flags & 4 ? ["paused"] : [])];
  return players > 1 ? `${parts.join(", ")}, ${players} players` : parts.join(", ");
};
// Each text is a plain function, never a call that makes one, so a bundle that leaves the table unread drops it whole.
const with_players = (text: string, n: number | undefined): string => (n === undefined || n <= 1 ? text : `${text}, ${n} players`);
export const MODULE_NOTICES = {
  copied_chars: { kind: "success", text: copied_chars_text },
  // The media keys (`media.act`) say what they did in the words the web page's notice uses, from numbers only: a count of players, a speed in hundredths, a volume in percent, a position in whole seconds.
  media_playing: { kind: "info", text: (n: number | undefined) => with_players("Playing", n) },
  media_paused: { kind: "info", text: (n: number | undefined) => with_players("Paused", n) },
  media_speed: { kind: "info", text: (n: number | undefined) => (n === undefined ? undefined : `Speed ${n / 100}x`) },
  media_volume: { kind: "info", text: (n: number | undefined) => (n === undefined ? undefined : `Volume ${n}%`) },
  media_volume_muted: { kind: "info", text: (n: number | undefined) => (n === undefined ? undefined : `Volume ${n}%, muted`) },
  media_seek: { kind: "info", text: (n: number | undefined) => (n === undefined ? undefined : clock(n)) },
  media_pip_on: { kind: "info", text: () => "Picture-in-picture on" },
  media_pip_off: { kind: "info", text: () => "Picture-in-picture off" },
  media_fullscreen_on: { kind: "info", text: () => "Fullscreen on" },
  media_fullscreen_off: { kind: "info", text: () => "Fullscreen off" },
  media_none: { kind: "warning", text: () => "No video or audio on this page" },
  media_no_video: { kind: "warning", text: () => "No video on this page" },
  media_play_blocked: { kind: "warning", text: () => "The page blocked play until you click it" },
  media_pip_refused: { kind: "warning", text: () => "This video cannot go to picture-in-picture" },
  media_fullscreen_refused: { kind: "warning", text: () => "This video cannot go fullscreen" },
  media_failed: { kind: "warning", text: () => "The player refused" },
  media_no_next: { kind: "warning", text: () => "No next video" },
  media_no_previous: { kind: "warning", text: () => "No previous video" },
  // The router's refusal of a count on a media key that moves by no step, word for word.
  media_count_refused: { kind: "warning", text: () => "times needs value up, down or percent" },
  // The keys of the media mode. A frame step says the position in hundredths of a second.
  media_muted: { kind: "info", text: () => "Muted" },
  media_unmuted: { kind: "info", text: () => "Unmuted" },
  media_loop_on: { kind: "info", text: () => "Loop on" },
  media_loop_off: { kind: "info", text: () => "Loop off" },
  media_captions_on: { kind: "info", text: () => "Captions on" },
  media_captions_off: { kind: "info", text: () => "Captions off" },
  media_no_captions: { kind: "warning", text: () => "No captions" },
  media_frame: { kind: "info", text: (n: number | undefined) => (n === undefined ? undefined : `Paused at ${n / 100} s`) },
  media_no_quality: { kind: "warning", text: () => "No quality control on this page" },
  // The typed line `media enter` on a restricted host, where the key `aa` starts the mode with no notice.
  media_mode_on: { kind: "info", text: () => "Media mode on" },
  media_info: { kind: "info", text: media_info_text },
  // An item mode key whose action a module without `item_ranges` does not run on its pages: a background tab and the range actions.
  item_not_here: { kind: "warning", text: () => "This item key does not run on this page" },
  item_no_link: { kind: "warning", text: () => "No link to open" },
  // A range whose toggles wait for the user's Enter, or whose anchor has no toggle.
  item_range_refused: { kind: "warning", text: () => "This range action does not run here" },
  // `]]` and `[[` on a page with no page code that is not the PDF viewer, in the words of a web page with no such link (src/content/next_page/main.ts).
  page_no_next: { kind: "warning", text: () => "No next page link" },
  page_no_previous: { kind: "warning", text: () => "No previous page link" },
  // The drop of `;gg`: the page took the drop, or no drag handler cancelled the dragover, so it refused the drag.
  grab_dropped: { kind: "success", text: () => "Grab dropped" },
  grab_ignored: { kind: "warning", text: () => "This page ignores a synthetic drag" },
  // The grab mode of `;Gg`, in the web grab's words: its keys when it starts, and the step after `[` or `]` in pixels.
  grab_keys: { kind: "info", text: () => "Grab: h j k l move, [ ] step, Enter drops, Escape cancels" },
  grab_step: { kind: "info", text: (n: number | undefined) => (n === undefined ? undefined : `Grab step ${n} px`) },
  grab_step_range: { kind: "info", text: () => "A range input keeps its own step" },
  // A window key that moved no focus, in the words the pane command's refusal uses, and one the window could not move for another reason.
  pane_none_left: { kind: "warning", text: () => "Nothing to focus on the left" },
  pane_none_right: { kind: "warning", text: () => "Nothing to focus on the right" },
  pane_none_up: { kind: "warning", text: () => "Nothing to focus above" },
  pane_none_down: { kind: "warning", text: () => "Nothing to focus below" },
  pane_stayed: { kind: "warning", text: () => "The focus did not move" },
  // The ask of `ga` in the module's own visual mode. `n` is the selection's length in code points, or the place in CHAT_REFUSAL_TEXTS of the module's refusal.
  chat_too_long: { kind: "warning", text: (n: number | undefined) => (n === undefined ? undefined : `The selection is too long (${n} of ${MAX_CHAT_TEXT_CHARS} characters)`) },
  chat_refused: { kind: "warning", text: (n: number | undefined) => (n === undefined ? undefined : (CHAT_REFUSAL_TEXTS[n] ?? CHAT_REFUSAL_TEXTS.at(-1))) },
} as const satisfies Record<ModuleNoticeId, { kind: ToastKind; text: (n: number | undefined, more?: readonly number[]) => string | undefined }>;
// The media notices that say an act did not happen. A macro replay of a media key stops at one, as the web page's refusal stops it. The module answers it as `notice_refusal(id)`, and the extension shows its text (`refusal_text_of`).
// A list literal, not a filter of MODULE_NOTICES, so a bundle that reads neither (the locked page shim) drops both. test/shared/browser_module_protocol.test.ts keeps it equal to the media warnings.
export const MEDIA_REFUSAL_NOTICES: readonly ModuleNoticeId[] = ["media_none", "media_no_video", "media_play_blocked", "media_pip_refused", "media_fullscreen_refused", "media_failed", "media_no_next", "media_no_previous", "media_count_refused", "media_no_captions", "media_no_quality"];
const NOTICE_REFUSAL_PREFIX = "notice:";
export const notice_refusal = (id: ModuleNoticeId): string => NOTICE_REFUSAL_PREFIX + id;
// A module refusal as the user reads it: a notice's text for a `notice_refusal`, else the text as it came.
export function refusal_text_of(error: string): string {
  const id = error.startsWith(NOTICE_REFUSAL_PREFIX) ? error.slice(NOTICE_REFUSAL_PREFIX.length) : undefined;
  return (id !== undefined && is_notice_id(id) && MODULE_NOTICES[id].text(undefined, undefined)) || error;
}

// The module copies at most this many characters, so a larger count is refused.
export const MAX_NOTICE_COUNT = 1_000_000;
// The most numbers a notice carries beside its count (`ns`).
export const MAX_NOTICE_COUNTS = 6;
// Each side shows or sends at most one notice per tab in this gap, so a held key cannot flood the bar.
export const NOTICE_MIN_GAP_MS = 250;

// The keys the module takes in DevTools, as data: a one-character key and an action from a fixed list. The module turns each tree action into an arrow key on the focused DevTools element, so the table can do no more than the arrow keys do. A one-character key never carries a modifier, so no DevTools shortcut and no Escape can be claimed.
// `hints.start` asks the extension for hints over DevTools (`devtools_hints.ask`). `visual.start` starts visual mode in the focused DevTools text area.
// The `search.` actions work in the Inspector only: `search.focus` focuses its Search HTML box, and `search.next` and `search.prev` press the box's own next and previous match buttons.
// `tool.prefix` holds a `g` whose next key `t` or `T` selects the next or previous tool, by the toolbox's own Ctrl+] and Ctrl+[. `tab.next` and `tab.prev` switch the browser tab. `cmdline.open` asks the extension for the command line panel (`devtools_cmdline.ask`).
export const DEVTOOLS_ACTIONS = ["tree.down", "tree.up", "tree.collapse", "tree.expand", "hints.start", "visual.start", "search.focus", "search.next", "search.prev", "tool.prefix", "tab.next", "tab.prev", "cmdline.open"] as const;
export type DevtoolsAction = (typeof DEVTOOLS_ACTIONS)[number];
export type DevtoolsKeyRow = { key: string; action: DevtoolsAction };
export const MAX_DEVTOOLS_KEY_ROWS = 16;
export const DEVTOOLS_TREE_KEYS: DevtoolsKeyRow[] = [
  { key: "j", action: "tree.down" },
  { key: "k", action: "tree.up" },
  { key: "h", action: "tree.collapse" },
  { key: "l", action: "tree.expand" },
];
// Pushed only to a module whose hello says `devtools_hints`: a module before it refuses a table with an action it does not know, and would lose the tree keys too.
export const DEVTOOLS_HINT_KEY: DevtoolsKeyRow = { key: "f", action: "hints.start" };
// A second key for the same action, under the same flag, since a module with `devtools_hints` takes any row for `hints.start`.
export const DEVTOOLS_HINT_SEMICOLON_KEY: DevtoolsKeyRow = { key: ";", action: "hints.start" };
// Pushed only to a module whose hello says `devtools_visual`, for the same reason.
export const DEVTOOLS_VISUAL_KEY: DevtoolsKeyRow = { key: "v", action: "visual.start" };
// Pushed only to a module whose hello says `devtools_search`, for the same reason.
export const DEVTOOLS_SEARCH_KEYS: DevtoolsKeyRow[] = [
  { key: "/", action: "search.focus" },
  { key: "n", action: "search.next" },
  { key: "N", action: "search.prev" },
];
// Pushed only to a module whose hello says `devtools_tools`, for the same reason. `g` holds a prefix whose second key the module owns: `t` selects the next tool and `T` the previous one (`gt` and `gT`). `J` and `K` switch browser tabs.
export const DEVTOOLS_TOOL_KEYS: DevtoolsKeyRow[] = [
  { key: "g", action: "tool.prefix" },
  { key: "J", action: "tab.next" },
  { key: "K", action: "tab.prev" },
];
// The second keys of the `g` prefix above with their panel labels, for `which_key.modes.devtools`. The module matches these keys in code, so the extension names them here to draw them.
export const DEVTOOLS_TOOL_SECOND_KEYS: readonly { keys: string; label: string }[] = [
  { keys: "t", label: "Next tool" },
  { keys: "T", label: "Previous tool" },
];
// Pushed only to a module whose hello says the `devtools_cmdline` feature, for the same reason. `:` opens the command line panel over the toolbox's inspected tab.
export const DEVTOOLS_CMDLINE_KEY: DevtoolsKeyRow = { key: ":", action: "cmdline.open" };
// The rows past the tree keys, each list behind the hello feature that runs it. A new feature adds its row of MODULE_FEATURES and its rows here, and the background pushes them.
export const DEVTOOLS_FLAGGED_KEYS = [
  { feature: "devtools_hints", keys: [DEVTOOLS_HINT_KEY, DEVTOOLS_HINT_SEMICOLON_KEY] },
  { feature: "devtools_visual", keys: [DEVTOOLS_VISUAL_KEY] },
  { feature: "devtools_search", keys: DEVTOOLS_SEARCH_KEYS },
  { feature: "devtools_tools", keys: DEVTOOLS_TOOL_KEYS },
] as const satisfies readonly { feature: HelloFeature; keys: readonly DevtoolsKeyRow[] }[];
// The keys of visual mode in DevTools, a push of their own (`devtools.visual_keys`), so a module before visual mode keeps its tree table. Each op moves the end of the selection or copies it.
// The module copies on its own, so no text ever comes back. Escape ends the mode in the module, as it ends the hints, since a one-character key cannot name it.
export const DEVTOOLS_VISUAL_OPS = ["char.back", "char.forward", "line.down", "line.up", "word.forward", "word.back", "line.start", "line.end", "copy"] as const;
export type DevtoolsVisualOp = (typeof DEVTOOLS_VISUAL_OPS)[number];
export type DevtoolsVisualRow = { key: string; op: DevtoolsVisualOp };
export const MAX_DEVTOOLS_VISUAL_ROWS = 16;
export const DEVTOOLS_VISUAL_KEYS: DevtoolsVisualRow[] = [
  { key: "h", op: "char.back" },
  { key: "l", op: "char.forward" },
  { key: "j", op: "line.down" },
  { key: "k", op: "line.up" },
  { key: "w", op: "word.forward" },
  { key: "b", op: "word.back" },
  { key: "0", op: "line.start" },
  { key: "$", op: "line.end" },
  { key: "y", op: "copy" },
];
const is_devtools_key = (key: unknown): key is string => typeof key === "string" && [...key].length === 1 && !/[\s\p{Cc}\p{Cf}]/u.test(key);

// A table that is not a list, is empty or too long, repeats a key or holds a row of the wrong shape fails whole. A row's unknown fields are ignored.
// A row whose action is text this version does not know is dropped alone (`devtools_rows_of`), so a newer extension's action costs the other rows nothing. A table of only such rows reads as empty.
function devtools_keys_problem(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_DEVTOOLS_KEY_ROWS) return `must be a list of 1 to ${MAX_DEVTOOLS_KEY_ROWS} rows`;
  const seen = new Set<string>();
  for (const row of value) {
    if (!is_record(row) || !is_devtools_key(row.key) || typeof row.action !== "string" || seen.has(row.key)) return "rows need one-character keys, each once, and an action";
    seen.add(row.key);
  }
  return undefined;
}
const devtools_rows_of = (value: unknown): DevtoolsKeyRow[] => (value as Record<string, unknown>[]).filter((row) => (DEVTOOLS_ACTIONS as readonly unknown[]).includes(row.action)).map((row) => ({ key: row.key as string, action: row.action as DevtoolsAction }));

// The same rule for the visual table, with its own ops and cap.
function devtools_visual_keys_problem(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_DEVTOOLS_VISUAL_ROWS) return `must be a list of 1 to ${MAX_DEVTOOLS_VISUAL_ROWS} rows`;
  const seen = new Set<string>();
  for (const row of value) {
    if (!is_record(row) || !is_devtools_key(row.key) || typeof row.op !== "string" || seen.has(row.key)) return "rows need one-character keys, each once, and an op";
    seen.add(row.key);
  }
  return undefined;
}
const devtools_visual_rows_of = (value: unknown): DevtoolsVisualRow[] => (value as Record<string, unknown>[]).filter((row) => (DEVTOOLS_VISUAL_OPS as readonly unknown[]).includes(row.op)).map((row) => ({ key: row.key as string, op: row.op as DevtoolsVisualOp }));

// The command that shows the which-key root list. Its leaf goes only to a module whose hello says `which_key_root`.
export const ROOT_LIST_COMMAND_ID = "help.whichkey";
// The commands the module may run and the shape of each arg. The command schema owns limits and defaults: the extension fills and checks them through the one validator (`check_args`) before it writes a row, so a row always holds every arg. The module checks the shape only.
export const MODULE_COMMAND_ARGS = {
  "tab.next": {},
  "tab.prev": {},
  "scroll.lines": { count: "int" },
  "scroll.pixels": { dx: "int", dy: "int" },
  "scroll.pages": { fraction: "number", count: "int" },
  "scroll.to": { percent: "number", axis: "axis" },
  "page.stop": {},
  "mode.insert": {},
  "mode.pass_next": {},
  "mode.set": { mode: "module_mode" },
  // The page keys. The frame script of `desertfox-page-keys.js` runs them in the tab, on every page the module takes keys on. An older module knows none of these ids and skips their leaves (`kept_tree`).
  "page.focus_field": { direction: "field_direction", steps: "int" },
  "page.focus_link": { direction: "field_direction", steps: "int" },
  "page.heading": { direction: "heading_direction", steps: "int" },
  "scroll.align": { position: "align_position" },
  // The PDF viewer only, in place (`native_leaf`). An older module skips the leaf, as for the page keys.
  "page.follow": { direction: "field_direction", steps: "int" },
  "page.focus_input": {},
  "page.blur": {},
  // Returns the keys from a frame to the page: the module blurs the frame element that holds the focus. A module that does not say `hint_frames` skips the leaf.
  "frame.exit": {},
  // The marks and the jump list. The module reads the page's scroll offset and the extension's stores keep the marks and places (`page_position`), so they persist and are shared with every page DesertFox runs on. `mark.add` and `mark.jump` take the key typed after the prefix (see `CAPTURE_NATIVES`).
  "mark.add": { key: "mark_add_key" },
  "mark.jump": { key: "mark_jump_key" },
  "mark.step": { direction: "field_direction", steps: "int" },
  "page.jump": { direction: "jump_direction", steps: "int" },
  // Shows the which-key root list (`WhichKeyTable.root`). The core itself defines it, because the panel is drawn by the which-key file in each window.
  // ROOT_LIST_COMMAND_ID. A computed key here keeps the whole table in every bundle that reads this file, the locked page shim too.
  "help.whichkey": {},
  // Caret and visual mode on a parent-process about: page, shown in the bar through `visual.report`. `line` is 1 for line visual mode. A leaf of these goes only to a module whose hello says the `v` hello feature.
  "mode.caret": { keep: "optional_int" },
  "mode.visual": { line: "optional_int" },
  // The one-shot media keys (`ap`, `a>`, `al`, `aP` and the rest), on the top frame of the selected tab. The module scans and acts with the extension's own media code (browser_module/sources/media.js) and says what it did through `notice.show`.
  "media.act": { action: "media_action", value: "media_value", times: "optional_int" },
} as const satisfies Record<string, Record<string, ArgKind>>;

// The natives whose leaf takes one typed key as an arg (`m` then a letter). The leaf sits under the capture token (the empty one), names the arg in `capture` and leaves it out of `args`. The module fills it from the key typed and runs nothing when the key does not fit the arg. `sample` is a value that fits, so the rest of the args are checked as for any leaf.
export const CAPTURE_NATIVES: Readonly<Record<string, { param: string; sample: string }>> = {
  "mark.add": { param: "key", sample: "a" },
  "mark.jump": { param: "key", sample: "a" },
};
// The directions of the jump list: `<C-o>` is older and `<C-i>` newer.
export const JUMP_DIRECTIONS = ["older", "newer"] as const;

// `zoom.apply`: one step of the PDF viewer's own zoom, and how many of them one request runs.
export const ZOOM_STEPS = ["in", "out", "reset"] as const;
export const MAX_ZOOM_TIMES = 10;
// Its two errors the extension tells apart from a module that does not know the kind. A page that is not the PDF viewer has no zoom for the module.
export const ZOOM_NOT_PDF = "This page is not the PDF viewer";
export const ZOOM_NOT_SELECTED = "The tab that asked is no longer selected";

// `page_history.go`: a signed distance through the tab's session history, back when negative. The module clamps it to the first and last entry.
export const MAX_HISTORY_STEPS = MAX_COUNT;

// The media keys the module runs itself on a locked page (`media.act`), on the top frame of the selected tab. The values are the step words of the default keys. A number value and `quality` need DesertFox's page code.
// `enter` starts the media mode and the actions after it are its keys: they go only to a module whose hello says `hint_media_mode` (MEDIA_MODE_ACTIONS).
export const MODULE_MEDIA_ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen", "skip", "enter", "mute", "loop", "captions", "frame", "info"] as const;
// The error `media.apply` answers for a page that is neither Reader View nor a restricted host. The extension then runs its own web path, so a page with no content script yet still gets the media bundle.
export const MEDIA_APPLY_NOT_MINE = "The browser module has no media on this page";
export const MEDIA_MODE_ACTIONS: readonly string[] = ["enter", "mute", "loop", "captions", "frame", "info"];
export const MODULE_MEDIA_VALUES = ["up", "down", "reset", "end", "percent", "next", "previous"] as const;
// The answer of `media.apply`, JSON text: a notice of MODULE_NOTICES whose id starts `media_`, and its count. Undefined for anything else.
export type MediaNotice = { notice: ModuleNoticeId; n?: number; ns?: number[] };
export function media_notice_of(text: unknown): MediaNotice | undefined {
  if (typeof text !== "string" || text.length > MAX_MEDIA_NOTICE_CHARS) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!is_record(value) || typeof value.notice !== "string" || !value.notice.startsWith("media_") || !is_notice_id(value.notice)) return undefined;
  if (arg_problem("notice_count", value.n) !== undefined || arg_problem("notice_counts", value.ns) !== undefined) return undefined;
  return { notice: value.notice as ModuleNoticeId, ...(value.n !== undefined && { n: value.n as number }), ...(value.ns !== undefined && { ns: [...(value.ns as number[])] }) };
}
const MAX_MEDIA_NOTICE_CHARS = 128;

// The commands that set a mode of the module itself, behind the hello feature `mode_keys`. An older module defines none of them, and one unknown native leaf makes it refuse the whole tree, so the extension leaves them out until the hello says the feature.
export const MODE_KEY_COMMAND_IDS = ["mode.insert", "mode.pass_next", "mode.set"] as const;
// The values `mode.set` takes on a locked page. The other modes need DesertFox's page code.
export const MODULE_MODES = ["ignore", "insert"] as const;
// The values `mode.start` takes: a typed `:mode` line on a locked page. Every mode the module enters itself, which is the `mode.set` values of `MODULE_MODES` and the visual ones.
export const START_MODES = ["caret", "visual", "visual_line", "insert", "ignore"] as const;
export type StartMode = (typeof START_MODES)[number];
// The commands the module takes in a text field, from the keymap's `insert` mode (the state's `insert_keys`). `mode.escape` leaves insert mode and drops the focus from the field, and `page.send_key` is the row that sends the page a plain Escape. `help.whichkey` shows the which-key root list. `register.paste` is `<C-r>`: the module takes the next key as the register name and asks the extension for its text (`register.read`).
export const INSERT_KEY_COMMAND_IDS = ["mode.escape", "page.send_key", "help.whichkey", "register.paste"] as const;
export type InsertKeyCommandId = (typeof INSERT_KEY_COMMAND_IDS)[number];
export const MAX_INSERT_KEY_ROWS = 8;
// A sequence such as `jk` has `keys` of 2 to MAX_INSERT_SEQUENCE_KEYS tokens and ends in a leave, send or which-key command. A one-token row keeps `key`, the shape every module reads. Only a module with the `insert_seq` feature reads `keys`.
export const MAX_INSERT_SEQUENCE_KEYS = 4;
export type InsertKeyRow = { key: string; id: InsertKeyCommandId } | { keys: string[]; id: InsertKeyCommandId };
// A paste row takes the register name as its next key, so it has no sequence form.
export const INSERT_SEQUENCE_COMMAND_IDS = ["mode.escape", "page.send_key", "help.whichkey"] as const;
// The longest wait the state's `insert_timeout_ms` may name, the cap of the `timeoutlen` setting.
export const MAX_INSERT_TIMEOUT_MS = 10000;

// The commands of Firefox's own sidebar. The module runs them only with the focus in the vertical tab strip or in the history, bookmarks or open tabs panel. None takes args.
export const SIDEBAR_COMMAND_IDS = ["sidebar.down", "sidebar.up", "sidebar.first", "sidebar.last", "sidebar.open", "sidebar.expand", "sidebar.collapse", "sidebar.close_item", "sidebar.filter", "sidebar.leave", "sidebar.visual", "sidebar.find_next", "sidebar.find_prev", "sidebar.select", "sidebar.move_down", "sidebar.move_up", "sidebar.duplicate", "sidebar.inert", "sidebar.drop"] as const;
// The commands of the `strip_find` hello feature: a module without it knows neither id, so the extension leaves their rows out.
export const STRIP_FIND_COMMAND_IDS: readonly SidebarCommandId[] = ["sidebar.find_next", "sidebar.find_prev"];
// The commands of the `strip_marks` hello feature: Space selects a tab of the strip, and J and K move the focused tab or the selected ones. A module without it knows none of the ids, so the extension leaves their rows out and the older module keeps its whole sidebar table.
export const STRIP_MARKS_COMMAND_IDS: readonly SidebarCommandId[] = ["sidebar.select", "sidebar.move_down", "sidebar.move_up"];
// The command of the `strip_tab_keys` hello feature: `sidebar.duplicate` copies the focused tab of the strip. A module without it knows no copy.
// `sidebar.inert` takes its key and does nothing, so the key never falls to normal mode. It needs no feature: every module shadows a row whose id it does not know, which does the same nothing.
export const STRIP_TAB_KEYS_COMMAND_IDS: readonly SidebarCommandId[] = ["sidebar.duplicate"];
// The command of the `strip_drop` hello feature: `sidebar.drop` moves the selected tabs of the strip beside the focused row. A module without it knows no drop, so M stays `quickmark.add` there.
export const STRIP_DROP_COMMAND_IDS: readonly SidebarCommandId[] = ["sidebar.drop"];
export type SidebarCommandId = (typeof SIDEBAR_COMMAND_IDS)[number];
export const is_sidebar_command_id = (id: unknown): id is SidebarCommandId => (SIDEBAR_COMMAND_IDS as readonly unknown[]).includes(id);
// `gg` needs two keys. The module holds one pending key, so no row is longer.
export const MAX_SIDEBAR_KEY_TOKENS = 2;
export type SidebarKeyRow = { keys: string[]; id: SidebarCommandId };
// The keys of a tab range started in the vertical strip (`sidebar.visual`), from the keymap's `tab_visual` mode. The module sends each as a `tab_range.key`, and the background matches it again. `move` keeps the range, `act` ends it once the run succeeds, and `end` only ends it. The module sends the first `end` row itself when another key or a focus move ends the range. `line` marks a key that opens the command line, so the module holds the keys typed behind it.
export const TAB_RANGE_KEY_KINDS = ["move", "act", "end"] as const;
export type TabRangeKeyKind = (typeof TAB_RANGE_KEY_KINDS)[number];
export type TabRangeKeyRow = { keys: string[]; kind: TabRangeKeyKind; line?: true };
// The keys of caret and visual mode on a parent-process about: page, from the keymap's `caret`, `visual` and `visual_line` modes, one table per mode. Each op is a move or act the module runs itself: the `char`, `line`, `word`, `big_word` (W B), `word_end` (e ge) and `big_word_end` (E gE) moves go back or forward, `line_start` and `line_end` are 0 and $, `line_first` is ^, `text_start` and `text_end` are gg and G, the `find_char` and `find_till` ops are f F t T, which take the key typed after the row's keys as the character, `find_repeat` and `find_repeat_back` are ; and , (the module keeps the last find), `swap` (o), `yank` (y) and `menu` (m, Firefox's own context menu at the end of the selection) run in a visual mode only, as do the text objects `object_word` (aw), `object_word_inner` (iw), `object_sentence` (as) and `object_sentence_inner` (is), and `to_caret`, `to_visual` and `to_visual_line` are the `mode.set` switches (v and V). Rows of one or two key tokens, as in the sidebar table. Counts stay with the module: a digit from 1 to 9, and a 0 after one, is always a count.
export const CARET_KEY_OPS = ["char_back", "char_forward", "line_up", "line_down", "word_back", "word_forward", "line_start", "line_end", "text_start", "text_end", "swap", "yank", "to_caret", "to_visual", "to_visual_line", "big_word_back", "big_word_forward", "word_end_back", "word_end_forward", "big_word_end_back", "big_word_end_forward", "line_first", "find_char_forward", "find_char_back", "find_till_forward", "find_till_back", "find_repeat", "find_repeat_back", "object_word", "object_word_inner", "object_sentence", "object_sentence_inner", "which_key", "ask_summarize", "ask_explain", "ask_quiz", "ask_proofread", "menu"] as const;
export type CaretKeyOp = (typeof CARET_KEY_OPS)[number];
// The ops whose row waits for the key typed after it as the character to find (f t F T).
export const FIND_CHAR_OPS: readonly CaretKeyOp[] = ["find_char_forward", "find_char_back", "find_till_forward", "find_till_back"];
// The ops the module refuses in caret mode, which has no selection.
export const VISUAL_ONLY_OPS: readonly CaretKeyOp[] = ["swap", "yank", "menu", "ask_summarize", "ask_explain", "ask_quiz", "ask_proofread", "object_word", "object_word_inner", "object_sentence", "object_sentence_inner"];
export const CARET_KEY_MODES = ["caret", "visual", "visual_line"] as const;
export type CaretKeyMode = (typeof CARET_KEY_MODES)[number];
export type CaretKeyRow = { keys: string[]; op: CaretKeyOp };
export type CaretKeys = Partial<Record<CaretKeyMode, CaretKeyRow[]>>;
// The keys of item mode on an about: page of the module's row table, from the keymap's `item` and `item_visual` modes, one table per mode. Each op is a step the module runs on its own list: the moves (in `item_visual` they extend the range), `align_*` (zt zz zb), `open` (Enter) and `toggle` (Space), the focus steps (Tab), `visual` and `end_visual` (v), `other_end` (o) and `escape` (a key bound to `mode.escape`). `none` takes the key and does nothing, so a key the mode binds never falls through to normal mode. A key with no row falls through to the normal keys, and Escape always leaves the mode. Counts stay with the module, as in the caret tables.
export const ITEM_KEY_OPS = ["down", "up", "left", "right", "first", "last", "next_section", "prev_section", "align_top", "align_center", "align_bottom", "open", "open_background", "toggle", "focus_next", "focus_prev", "visual", "end_visual", "other_end", "toggle_range", "open_range", "escape", "none"] as const;
export type ItemKeyOp = (typeof ITEM_KEY_OPS)[number];
export const ITEM_KEY_MODES = ["item", "item_visual"] as const;
export type ItemKeyMode = (typeof ITEM_KEY_MODES)[number];
export type ItemKeyRow = { keys: string[]; op: ItemKeyOp };
export type ItemKeys = Partial<Record<ItemKeyMode, ItemKeyRow[]>>;
// The keymap modes the module matches on a surface of its own, one closed op list per mode. The module maps each op to an action of its own table, so a row never names a key to type or an element to act on. Rows may be chords and run up to MAX_SEQUENCE_KEYS tokens, the depth the shared matcher walks in the tree.
// `popup` walks Firefox's menus and panels: the moves are the arrow keys and Home and End there, `activate` is Enter, `close` closes the menu and `which_key` shows the mode's root list. A row that binds `<Enter>` to `activate` or `<Escape>` to `close` leaves the key to Firefox, whose own Enter and Escape do that and more (Escape closes one submenu level).
// `devtools` is for the DevTools lists and trees: the moves go to another row, `collapse` and `expand` fold one, and the other ops are the actions of the pushed DevTools table (DEVTOOLS_ACTIONS) by a name each. A module that does not know the mode runs the pushed table.
export const KEYMAP_MODE_OPS = {
  popup: ["down", "up", "left", "right", "first", "last", "activate", "close", "which_key"],
  devtools: ["down", "up", "collapse", "expand", "first", "last", "hints", "visual", "search_focus", "search_next", "search_prev", "tool_next", "tool_prev", "tab_next", "tab_prev", "cmdline", "which_key"],
} as const;
export type KeymapModeName = keyof typeof KEYMAP_MODE_OPS;
// A list literal, not `Object.keys`, so a bundle that reads neither drops both. test/shared/browser_module_keymap_modes.test.ts keeps it whole.
export const KEYMAP_MODE_NAMES = ["popup", "devtools"] as const satisfies readonly KeymapModeName[];
export type KeymapModeOp<M extends KeymapModeName = KeymapModeName> = (typeof KEYMAP_MODE_OPS)[M][number];
export type KeymapModeRow<M extends KeymapModeName = KeymapModeName> = { keys: string[]; op: KeymapModeOp<M> };
export type KeymapModes = { [M in KeymapModeName]?: KeymapModeRow<M>[] };
// The hello feature that lets the extension send each mode's rows and panels. A mode with none gets its rows whatever the hello says: a module that does not know the mode ignores them.
export const KEYMAP_MODE_FEATURES = { popup: "popup_keymap", devtools: undefined } as const satisfies Record<KeymapModeName, HelloFeature | undefined>;
// The keys of the media mode on a locked page, from the keymap's `media` mode with its parent's keys resolved in (`media_rows_of`), for a module whose hello says `hint_media_mode`. A row of one or two key tokens runs a `media.act` action with a step word, `leave` ends the mode, `quality` says the page has no quality control, since no site player runs here, and `which_key` shows the mode's key list (`keymap_modes.media.root`, for a module whose hello says `media_which_key_root`) and leaves the key to the page when the module draws none. `pass` lists what the mode leaves to the module's normal walk: full key paths of up to MAX_SEQUENCE_KEYS tokens (`f`, `:`, `; y m`), written with a space. A module from before full paths took two tokens, refuses a table with a longer one and starts no media mode. Every other key goes to the page. Digits count, and Escape always ends the mode.
export const MEDIA_KEY_ACTIONS = [...MODULE_MEDIA_ACTIONS.filter((action) => action !== "enter"), "leave", "quality", "which_key"] as const;
export type MediaKeyAction = (typeof MEDIA_KEY_ACTIONS)[number];
export type MediaKeyValue = (typeof MODULE_MEDIA_VALUES)[number];
export type MediaKeyRow = { keys: string[]; action: MediaKeyAction; value?: MediaKeyValue };
export type MediaKeys = { rows: MediaKeyRow[]; pass: string[] };
// The default keymap's rows come to about 25.
export const MAX_MEDIA_KEY_ROWS = 64;
export const MAX_MEDIA_PASS_KEYS = 16;
// The keys of the grab mode on a locked page, from the keymap's `grab` mode (`grab_rows_of`), for a module with `hint_grab_move`. A row is one key token and one op: a `grab.move` direction, a `grab.step` scale, `drop`, `cancel` or `which_key`, which shows the mode's key list. A module skips a row whose op it does not know. Escape always cancels, so no row takes it. Every other key goes to the page.
export const GRAB_KEY_OPS = ["left", "down", "up", "right", "finer", "coarser", "drop", "cancel", "which_key"] as const;
export type GrabKeyOp = (typeof GRAB_KEY_OPS)[number];
export type GrabKeyRow = { key: string; op: GrabKeyOp };
export const MAX_GRAB_KEY_ROWS = 32;
// Keys no table takes: the arrow keys, alone or with Shift, are Firefox's own caret moves on these pages, and the module always runs Escape itself (a visual mode goes to caret mode, caret mode ends, a waiting find only loses the wait).
export const is_reserved_caret_key = (token: string): boolean => /^(?:<(?:S-)?Arrow(?:Left|Right|Up|Down)>|<Escape>)$/.test(token);
// The command whose bindings the module takes with the focus in Firefox's own dialogs, windows and panels, where no content script hears a key. It starts the hints over that place.
export const CHROME_HINT_COMMAND_ID = "hint.browser";
// The one-shot normal prefix, whose `browser` chords the state carries as `normal_once_keys`.
export const NORMAL_ONCE_COMMAND_ID = "mode.normal_once";
export const MAX_CHROME_HINT_BINDINGS = 4;
export const MAX_CHROME_HINT_KEY_TOKENS = 4;
// The hint mode keys the module acts on itself in a session: a single key bound in the hint keymap to `mode.escape` or `help.whichkey`, beside the keys the picker takes. Plain Escape needs no row, since it always ends a session.
export const HINT_MODE_KEY_OPS = ["escape", "whichkey"] as const;
export type HintModeKeyRow = { key: string; op: (typeof HINT_MODE_KEY_OPS)[number] };
export const MAX_HINT_MODE_KEYS = 16;
// The text of one target that the module sends for text mode (`/`), and the typed query the extension sends back to draw. The module cuts each target's text to this.
export const CHROME_HINT_TEXT_CHARS = 64;
// The most parts a session's texts come in. The targets of 400 targets take about 4 parts, and the from-module list keeps only its newest 16, so the texts of a session stay well within it: a text past the parts is left out, and text mode skips its target.
export const MAX_CHROME_HINT_TEXT_PARTS = 6;

export type ModuleCommandId = keyof typeof MODULE_COMMAND_ARGS;

export type ModuleArgs = Record<string, number | string | number[] | DevtoolsKeyRow[] | DevtoolsVisualRow[]>;
export type KeyRow = { key: string; id: ModuleCommandId; args: ModuleArgs };
// What the status bar shows of a tab beyond its mode, all optional. `pending` holds the keys of a half-typed sequence (a held group included), `count` a typed count, `pass` that pass-next is armed, `once` that <A-o> waits for its one normal command, `site` the label of a site mode and `recording` the register a macro records into. A private tab never has `site`.
export type BarFields = { pending?: string[]; count?: number; pass?: true; once?: true; site?: string; recording?: string };
// A message in the bar's slot for the tab: `until` is epoch milliseconds, and the module stops drawing it then. `id` counts up, so a repeat of the same text draws again. The extension writes it, and a page never reports one.
export type BarToast = { id: number; text: string; kind: ToastKind; until: number };
export type TabState = { mode: BadgeMode; live: boolean; toast?: BarToast } & BarFields;
// `reported` is the mode and vim part as the page said them, which the extension resolves into `mode` by what the module's hello says. It keeps the entry right when the hello comes after the report. The module reads `mode` only.
// What the sidebar panel of another add-on reports while DesertFox's page code runs there, keyed in `surfaces` by the `browserId` of the panel's <browser>. The panel draws no badge and no which-key, so the status bar shows this while the panel has the focus and the module's which-key lists its keys. `list` counts the panel's asks for the root list, so a new count shows it. A panel has no site label, and the recording and the message slot stay the tab's.
export type SurfaceState = { mode: BadgeMode; list?: number; reported?: { mode: Mode; badge?: VimBadgeMode } } & Pick<BarFields, "pending" | "count" | "pass" | "once">;
export const MAX_STATE_SURFACES = 32;
export const MAX_TOAST_CHARS = 200;
const TOAST_KINDS: readonly string[] = ["error", "warning", "info", "success"] satisfies ToastKind[];
// The roles the bar's mode badge takes from the theme, for the dark and the light scheme.
// The which-key panel takes `bg_core`, `fg_core`, `primary` and `secondary`. An older module reads only the roles it knows.
export const BAR_ROLES = ["bg_core", "mode_normal", "mode_insert", "mode_ignore", "mode_caret", "mode_visual", "mode_item", "mode_media", "fg_core", "primary", "secondary"] as const;
// Each optional role is dropped unless it is a color, so a state from an older extension still validates. Without `mode_command` the module uses the normal color, and without a toast role it uses the color of the page's toast. `bg_mantle`, `selection` and `fg_muted` are the strip look's section colors (bar fill, inner sections, fallback text); a module of an older level ignores them, and the strip falls back to its own defaults without them.
export const BAR_OPTIONAL_ROLES = ["mode_command", "error", "warn", "info", "ok", "bg_mantle", "selection", "fg_muted"] as const;
export type BarRole = (typeof BAR_ROLES)[number];
export type BarColors = Record<BarRole, string> & Partial<Record<(typeof BAR_OPTIONAL_ROLES)[number], string>>;
export type BarTheme = { dark: BarColors; light: BarColors };
// What the settings say about the bar. The state carries it only while `browser_bar` is on, so its absence tells the module not to draw.
export type BarWidget = (typeof BROWSER_BAR_WIDGETS)[number];
export type BarConfig = { left: BarWidget[]; right: BarWidget[]; border: (typeof BROWSER_BAR_BORDERS)[number]; mode_style?: (typeof BROWSER_BAR_MODE_STYLES)[number]; look?: (typeof BROWSER_BAR_LOOKS)[number]; focus_edge?: boolean };
// `blur_on_load` is the setting of that name, so the module takes the focus out of a field a locked page focused as it loaded. Absent means off.
// `relative_tab_numbers` is the setting `browser_relative_tab_numbers`, so the module numbers the tab strip. It is not part of `bar`, which is absent while the status bar is off.
// `page_hints` says the extension answers `page_hints.want`, so the module may start hints on Firefox's own pages. Without it the hint keys there keep the notice.
// `which_key` holds the which-key panels of the tree, drawn by the module where no DesertFox page code runs.
// `hint_reload` says the extension takes a second read of a hint session's targets. Without it the module never reads a session again.
// `hint_mode_keys` says the extension runs a module session's keys through the hint mode picker (`/`, Tab, Shift-Tab, Enter), and holds the rows of HintModeKeyRow. An older module ignores it, and a module that finds none keeps to labels.
export type ModuleState = { v: number; enabled: boolean; keys: KeyRow[]; tabs: Record<string, TabState>; bar_theme?: BarTheme; ui_style?: UiStyleName; bar?: BarConfig; blur_on_load?: boolean; relative_tab_numbers?: true; tree?: ScopeTree; address_trees?: AddressTree[]; sidebar_keys?: SidebarKeyRow[]; chrome_hint_keys?: string[][]; page_hints?: true; hint_reload?: true; which_key?: WhichKeyTable; normal_once_keys?: string[]; focus_keys?: string[]; pane_groups?: string[]; sidebar_groups?: string[]; insert_keys?: InsertKeyRow[]; insert_timeout_ms?: number; hint_mode_keys?: HintModeKeyRow[]; tab_range_keys?: TabRangeKeyRow[]; caret_keys?: CaretKeys; media_keys?: MediaKeys; grab_step_px?: number; grab_keys?: GrabKeyRow[]; item_keys?: ItemKeys; keymap_modes?: KeymapModes; replay?: ReplayField; window_keys?: WindowKeyRow[]; surfaces?: Record<string, SurfaceState>; vim_field?: VimFieldKeys };
// `vim_field`: the keys of a vim session in a search box of the history or bookmarks sidebar (VimFieldKeys), for a module whose hello says `vim_field`. Only an extension that answers `vim_field.keys` writes it, so a module never enters a mode where no key acts.
// `surfaces`: the entries of SurfaceState. An older module ignores the field, so a panel then shows no mode and no list of keys.
// `window_keys`: the chords the module takes in the whole browser window, ahead of every other key, from the keymap's `window` table. An older module ignores the field, so its chords keep what they ran before, and the hello's `p` says which module takes them.
// `replay`: the tabs a running macro replay reached, for a module with the `macro_replay_stop` feature. There the module holds the keys the tree binds and sends Escape as `macro.replay_stop`, as a page holds them (`replay_hold`). `finished` says the replay ran every step, so the held keys run. The field gone, or there without the tab, drops them. An older module ignores the field.
export type ReplayField = { tabs: number[]; finished?: true };
// The tabs one replay reaches past this go unheld, as a page past MAX_STATE_TABS has no tab entry.
export const MAX_REPLAY_TABS = 32;
// replay_of: a bad field is left out, which drops any held keys.
export function replay_of(value: unknown): ReplayField | undefined {
  if (!is_record(value) || !Array.isArray(value.tabs) || value.tabs.length > MAX_REPLAY_TABS || !value.tabs.every((tab) => Number.isSafeInteger(tab) && tab >= 0)) return undefined;
  return { tabs: [...(value.tabs as number[])], ...(value.finished === true && { finished: true as const }) };
}
// `grab_step_px`: the `grab_step_px` setting, the start step of the grab mode on a locked page, for a module with the `hint_grab_move` feature. A value off the GRAB_STEPS_PX ladder is left out, and the module then starts at its default.
// `grab_keys`: the keys of the grab mode on a locked page, for a module with the `hint_grab_move` feature. An older module ignores the field, and a module that finds none or a bad one keeps its fixed table.
// `item_keys`: the keys of item mode on the module's about: pages, for a module with the `item_mode` feature. An older module ignores the field.
// `keymap_modes`: the rows of each keymap mode (KEYMAP_MODE_OPS), for a module with that mode's feature if it has one (KEYMAP_MODE_FEATURES). An older module ignores the field, and a surface whose rows are missing or bad keeps its fixed keys.
// `media_keys`: the keys of the media mode on a locked page, for a module with the `hint_media_mode` feature. An older module ignores the field.
// `caret_keys`: the user's keys of caret and visual mode on a parent-process about: page, for a module with the `caret_keys` feature. An older module ignores the field and keeps its fixed table.
// `tab_range_keys`: the keys of a tab range in the strip. An older module ignores the field, and its sidebar leaves the `sidebar.visual` key to Firefox.
// `normal_once_keys`: the chords bound to `mode.normal_once`, so the module starts the one-shot prefix in the sidebar on the keydown itself, before a key typed fast behind it. An older module ignores the field and waits for `sidebar.normal_once`.
// `focus_keys`: the key paths of the tree's forward leaves whose command moves the focus on purpose (a pane focus), so the module leaves the focus where the command put it. An older module ignores the field.
// `pane_groups`: up to MAX_PANE_GROUPS one-key prefixes of the normal tree that hold pane commands (`e` by default), so docked DevTools and the sidebar start the group on any of them. A modifier chord is left out: DevTools and the sidebar pass those on. An older module keeps `e`.
export const MAX_NORMAL_ONCE_KEYS = 4;
export const MAX_FOCUS_KEYS = 64;
// The normal-mode keys DesertFox runs on a locked page, as a prefix tree the module matches with `src/shared/keys/matcher.ts` (see `src/shared/browser_module_scope.ts`). `keys` stays beside it for a module that predates the tree.
// A leaf is `forward`, which the module sends back as a `run` request with the keys it matched, or a command the module runs itself with its args. A forward leaf holds no command, so a module never learns more than which keys to take.
export type NativeLeaf = { native: ModuleCommandId; args: ModuleArgs; count_rule?: "repeat" | { param: string }; capture?: string };
export type ScopeNode = "forward" | NativeLeaf | ScopeTree;
// `line_keys`, on the root only: the key paths (tokens joined by one space) of the forward leaves that open the command line. After one of them the module holds the keys that follow until the line has the focus, so they never run on the page. An older module ignores the field.
// `find_keys`, on the root only: the key paths of the forward leaves that open the find line (`/` and `?`). In a private window the module leaves them to Firefox, so its own quick find works there, because DesertFox find is refused in private tabs. An older module ignores the field.
// `hint_keys`, on the root only: the key paths of the hint leaves, which need page code and so are not in the tree. Where hints cannot run now, the module claims them and sends the first one as a `run`, so the extension says why. An older module ignores the field.
// `register_keys`, on the root only: the extension accepts a register (`"a`) before the keys of a `run`. A module that sees no flag keeps a register typed on a locked page silent. An older module ignores the field.
// `records_keys` and `records_private_keys`, on the root only: a macro records in the normal windows or in the private ones, and the module reports each native leaf it ran in a window of that privacy as a `macro.step`. An older module ignores the fields.
export type ScopeTree = { children: Record<string, ScopeNode>; line_keys?: string[]; hint_keys?: string[]; find_keys?: string[]; register_keys?: true; records_keys?: true; records_private_keys?: true };
// The longest key sequence the tree holds and a run request names. A count is no key of it.
export const MAX_SEQUENCE_KEYS = 8;
// The default keymap's tree is about 7 KB as JSON and one with 400 more three-key sequences about 18 KB (test/browser_module_scope.test.ts measures both). The cap leaves room above that.
export const MAX_TREE_BYTES = 32 * 1024;
// The tree of the about: pages that site rules name, in place of `tree` there. `sites` are the rule patterns the tree serves (`about:name` or `about:name*`, see `about_pattern_of`), and the module takes the longest one that covers the tab's address. `off` says the rules turn DesertFox off on those pages, so the module takes no key there. The state holds at most MAX_ADDRESS_TREES of them, one per distinct tree: a page past them keeps `tree`. An older module ignores the field and keeps `tree` everywhere, and no private tab uses one.
export type AddressTree = { sites: string[]; tree: ScopeTree; off?: true };
export const MAX_ADDRESS_TREES = 8;
export const MAX_ADDRESS_TREE_SITES = 32;
// The which-key panel of each branch of the tree, keyed by its path (tokens joined by one space), the root left out. Built from the same rows the page's panel shows (`panel_after_prefix`), so the module draws text and never learns a command. A row has no description: the page shows it on hover, and the module's panel takes no pointer.
// `delay_ms` and `skip` are the settings `which_key_delay_ms` and `which_key_skip`, `border` is `which_key_border`. A delay of 0 turns the prefix panels off: `panels` is then empty and only `root` shows.
// `slot` marks a leaf that runs `workspace.slot` with that number, so the module can put the live workspace text on the row (`workspaces.read`). An older module ignores it.
export type WhichKeyTableRow = { keys: string; command: string; more?: true; slot?: number };
// The highest slot a row names, which is also the most rows a `workspaces.read` reply holds.
export const MAX_WORKSPACE_SLOT = 32;
// A row of the `workspaces.read` reply: the text the `w` panel shows for the workspace of that number, and whether this window shows it (`current`) or another one does (`muted`).
export type WorkspaceSlotRow = { slot: number; text: string; current?: true; muted?: true };
export type WhichKeyTablePanel = { title: string[]; rows: WhichKeyTableRow[] };
// `root` is the panel of the keys with nothing typed, which `help.whichkey` shows on a locked page. An older module ignores it. `hint` and `media` are the key lists of the hint session and the media mode, for the same key in those modes.
// `modes` holds a panel set per table the module matches outside the tree, keyed by path as `panels` is: `sidebar` for the sidebar table (its rows and the `hint.browser` bindings) and `range` for the strip's tab range and `devtools` for the DevTools `g` group, whose second keys the module owns (`DEVTOOLS_TOOL_SECOND_KEYS`). A feature names its set when it tells the core its half-typed keys (`set_pending_keys`). An older module ignores the field.
export const WHICH_KEY_MODE_SOURCES = ["sidebar", "range", "devtools", "surface", "addon_popup"] as const;
export type WhichKeyModeSource = (typeof WHICH_KEY_MODE_SOURCES)[number];
export const MAX_WHICH_KEY_MODE_PANELS = 16;
// `keymap_modes` holds each keymap mode's panels, apart from `modes` so a mode may share a set's name: `root`, which `show_root_list(win, "keymap:<name>")` draws, and the prefix panels keyed by path, which a feature picks with the source `keymap:<name>` of `set_pending_keys`. An older module ignores the field.
// `WHICH_KEY_ROOT_MODES` are the modes that hold a root list there. All but `media` have no panels of their own. Their rows come from their own tables, not from `keymap_modes` rows. `devtools` is a keymap mode too, and its list still comes from the pushed DevTools table. The module asks for a list by name and goes on as before without one, so no hello feature gates it.
export const WHICH_KEY_ROOT_MODES = ["sidebar", "range", "item", "item_visual", "grab", "devtools", "caret", "visual", "visual_line", "surface", "addon_popup", "media"] as const;
export type WhichKeyRootMode = (typeof WHICH_KEY_ROOT_MODES)[number];
// Every name in the order it was added, which the table keeps. A module takes the first names up to its limit, so a later name goes last and an older module keeps every list it draws. A module whose hello does not say `which_key_root` counts as one that refuses a whole table of more than LEGACY_MAX_WHICH_KEY_KEYMAP_MODES names.
export const WHICH_KEY_LIST_MODES = ["popup", "sidebar", "range", "item", "item_visual", "grab", "devtools", "caret", "visual", "visual_line", "devtools_rows", "media", "surface", "addon_popup"] as const satisfies readonly (KeymapModeName | WhichKeyRootMode | typeof DEVTOOLS_ROWS_LIST | "media")[];
// The list of the state's `devtools` rows. A module that runs the rows reads it as the source `keymap:devtools`, in place of the pushed table's `devtools` list, which stays for a module that does not run them. A module whose hello does not say `which_key_root` never draws it.
export const DEVTOOLS_ROWS_LIST = "devtools_rows";
// The `media` entry holds only prefix panels, for the source `keymap:media`: the groups of the media mode's `pass` paths on a locked page (`media_keys`). Its root list sits beside them, for a module whose hello says `media_which_key_root`. A module that does not run `pass` groups never asks for a panel of it.
export const MAX_WHICH_KEY_KEYMAP_MODES = 16;
export const LEGACY_MAX_WHICH_KEY_KEYMAP_MODES = 8;
export type WhichKeyModePanels = { root?: WhichKeyTablePanel; panels: Record<string, WhichKeyTablePanel> };
export type WhichKeyTable = { delay_ms: number; skip?: string[]; border: WhichKeyBorder; panels: Record<string, WhichKeyTablePanel>; root?: WhichKeyTablePanel; hint?: WhichKeyTablePanel; modes?: Partial<Record<WhichKeyModeSource, Record<string, WhichKeyTablePanel>>>; keymap_modes?: Partial<Record<KeymapModeName | WhichKeyRootMode | typeof DEVTOOLS_ROWS_LIST | "media", WhichKeyModePanels>> };
// The default table is about 38 KB of the 64 KB cap (test/background/browser_module_which_key.test.ts measures it). A table over a limit is left out, and the module draws no panel. A module from before the cap went up from 48 KB leaves out a whole table over that.
export const MAX_WHICH_KEY_BYTES = 65_536;
export const MAX_WHICH_KEY_PANELS = 256;
export const LEGACY_MAX_WHICH_KEY_PANELS = 64;
export const MAX_WHICH_KEY_ROWS = 80;
// The first-key list (`root`) of a module whose hello says `which_key_root`. Every other panel, and the root of any other module, keeps MAX_WHICH_KEY_ROWS.
export const MAX_WHICH_KEY_ROOT_ROWS = 96;
export const MAX_WHICH_KEY_TITLE_PARTS = MAX_SEQUENCE_KEYS;
export const MAX_WHICH_KEY_LABEL_CHARS = 60;
export const MAX_WHICH_KEY_SKIP = 64;
export const MAX_WHICH_KEY_DELAY_MS = 60_000;
export const WHICH_KEY_BORDERS = ["square", "round", "chamfer"] as const satisfies readonly WhichKeyBorder[];
// The hello holds nothing else. An older module also sent flags, feature bits and numbers, which the extension ignores.
export type ModuleHello = { v: number; module_version: string; level?: number; off?: ModulePart[] };
// `level`: the module level, a whole number. A hello without it, or with a value that is not a whole number of at least 1, says 0. `off`: the parts of MODULE_FEATURES that do not run. A name this version does not know is dropped, and a value that is not a list reads as empty.

// Whether the hello says this feature: its level is at least the feature's minimum in MODULE_FEATURES, and the feature's part is not in `off`. A hello with no level says no feature.
export function has_hello_feature(hello: Pick<ModuleHello, "level" | "off"> | undefined, feature: HelloFeature): boolean {
  for (const [part, row] of Object.entries(MODULE_FEATURES) as [ModulePart, Record<string, number>][]) if (Object.hasOwn(row, feature)) return (hello?.level ?? 0) >= row[feature]! && !(hello?.off ?? []).includes(part);
  return false;
}

// Whether the module follows the Space toggle of a page hint session: `rapid_toggle` stands on `hint_links`, so a module with only one of them gets none.
export const module_toggles_rapid = (hello: Pick<ModuleHello, "level" | "off"> | undefined): boolean => has_hello_feature(hello, "hint_links") && has_hello_feature(hello, "rapid_toggle");

// Whether the module takes the caret and visual picks of `;v` and `;V`: the actions start its own modes, so it needs both features.
export const module_runs_visual_hints = (hello: Pick<ModuleHello, "level" | "off"> | undefined): boolean => has_hello_feature(hello, "visual_hints") && has_hello_feature(hello, "visual_mode");

export const MAX_HELLO_KEY_ROWS = 64;
const MAX_HELLO_LEVEL = 1000;

// The hello's level read as foreign input: a whole number from 1 up, cut to MAX_HELLO_LEVEL, else undefined.
const hello_level_of = (value: unknown): number | undefined => (typeof value === "number" && Number.isInteger(value) && value >= 1 ? Math.min(value, MAX_HELLO_LEVEL) : undefined);

// The key rows per caret table that the module's hello says it reads.
export const module_key_rows = (hello: Pick<ModuleHello, "level" | "off"> | undefined): number => (has_hello_feature(hello, "caret_keys") ? MAX_HELLO_KEY_ROWS : MAX_KEY_ROWS);

// How much of the which-key table the module's hello says it reads.
export type WhichKeyLimits = { modes: number; root_rows: number };
export const module_which_key_limits = (hello: Pick<ModuleHello, "level" | "off"> | undefined): WhichKeyLimits => (has_hello_feature(hello, "which_key_root") ? { modes: MAX_WHICH_KEY_KEYMAP_MODES, root_rows: MAX_WHICH_KEY_ROOT_ROWS } : { modes: LEGACY_MAX_WHICH_KEY_KEYMAP_MODES, root_rows: MAX_WHICH_KEY_ROWS });

// The range table rows that the module's hello says it reads.
export const module_tab_range_rows = (hello: Pick<ModuleHello, "level" | "off"> | undefined): number => (has_hello_feature(hello, "strip_range_rows") ? MAX_TAB_RANGE_ROWS : MAX_KEY_ROWS);

// Whether the module takes the state's `window_keys`.
export const module_takes_window_keys = (hello: Pick<ModuleHello, "level" | "off"> | undefined): boolean => has_hello_feature(hello, "pane_moves");

// What the module takes for a tab id the state does not list.
export const ABSENT_TAB: TabState = { mode: "normal", live: false };
export const tab_state_in = (state: ModuleState, tab_id: number | string): TabState => state.tabs[String(tab_id)] ?? ABSENT_TAB;

export type Checked<T> = { ok: true; value: T } | { ok: false; problem: string };
const bad = (problem: string): { ok: false; problem: string } => ({ ok: false, problem });

const is_record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
export const is_module_command_id = (id: unknown): id is ModuleCommandId => typeof id === "string" && Object.hasOwn(MODULE_COMMAND_ARGS, id);
const is_message_id = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= MAX_MESSAGE_ID_CHARS && /^[A-Za-z0-9_-]+$/.test(id);
// One normalized key token: a character, or a name in angle brackets. No spaces or control characters.
export const is_key_token = (key: unknown): key is string => typeof key === "string" && key.length > 0 && key.length <= MAX_KEY_CHARS && !/[\s\p{Cc}\p{Cf}]/u.test(key);

// Vim mode in a search box of Firefox's history or bookmarks sidebar (`vim_field.keys`, `vim_field.end`). The background runs the session on a mirror of the box (`background/vim_field.ts`), and the module only lands the edit an answer names. The module's copies are in browser_module/desertfox-vim-field.js, which test/browser_module/vim_field.test.ts keeps equal.
export const VIM_FIELD_PLACES = ["history", "bookmarks"] as const;
export type VimFieldPlace = (typeof VIM_FIELD_PLACES)[number];
// `back` is Escape in an insert of the session, which brings no keys.
export const VIM_FIELD_OPS = ["keys", "back"] as const;
export const VIM_FIELD_MODES = ["vim", "vim_insert", "vim_visual", "vim_visual_line", "vim_replace", "end"] as const;
export type VimFieldMode = (typeof VIM_FIELD_MODES)[number];
// A box with a longer text types normally: the module starts no session there.
export const MAX_VIM_FIELD_TEXT = 1000;
export const MAX_VIM_FIELD_KEYS = 16;
export const MAX_VIM_FIELD_NOTE_CHARS = 120;
// The module waits this long for an answer, and a request read later is too old to run.
export const VIM_FIELD_ANSWER_MS = 1000;
const MAX_VIM_FIELD_STATE_KEYS = 16;
const is_vim_field_keys = (value: unknown): value is string => typeof value === "string" && (value === "" || (value.split(" ").length <= MAX_VIM_FIELD_KEYS && value.split(" ").every(is_key_token)));
const is_vim_field_text = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_VIM_FIELD_TEXT && !/[\r\n]/.test(value);
// What the answer may type: no line break and no control character but a tab. Format characters pass, because joined emoji and some scripts need them.
const is_vim_field_insert = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_VIM_FIELD_TEXT && !/[^\P{Cc}\t]/u.test(value);

export type VimFieldRequest = { tab_id: number; place: VimFieldPlace; session: number; seq: number; op: (typeof VIM_FIELD_OPS)[number]; keys: string; text: string; start: number; end: number; backward: number; max_length: number };

// The checks between the args of `vim_field.keys`, which each arg's own kind cannot make. Undefined for a request that fails one.
export function vim_field_request_of(args: ModuleArgs): VimFieldRequest | undefined {
  const { tab_id, place, session, seq, op, keys, text, start, end, backward, max_length } = args as Record<string, unknown>;
  const whole = (value: unknown, least: number): value is number => Number.isSafeInteger(value) && (value as number) >= least;
  if (!whole(tab_id, 0) || !whole(session, 1) || !whole(seq, 1) || !whole(start, 0) || !whole(end, 0) || !whole(max_length, -1) || (backward !== 0 && backward !== 1)) return undefined;
  if (!(VIM_FIELD_PLACES as readonly unknown[]).includes(place) || !(VIM_FIELD_OPS as readonly unknown[]).includes(op) || !is_vim_field_keys(keys) || !is_vim_field_text(text)) return undefined;
  if (start > end || end > text.length || (op === "keys") !== (keys !== "")) return undefined;
  return { tab_id, place: place as VimFieldPlace, session, seq, op: op as VimFieldRequest["op"], keys, text, start, end, backward, max_length };
}

// `used` keys of the request ran, and the module types the rest into the box, because the key after them entered an insert. `edit` is the net edit of them all over the text the request sent, and `start`, `end` and `backward` the selection after it. `note` is a refusal to show, such as "Nothing to undo".
export type VimFieldAnswer = { seq: number; used: number; edit?: [start: number, end: number, insert: string]; start: number; end: number; backward: number; mode: VimFieldMode; pending: string[]; note?: string };

// The module's check of an answer, as foreign input: undefined when any field fails, and the module then lands nothing and ends the session.
export function vim_field_answer_of(text: unknown, sent: { seq: number; keys: number; text: string }): VimFieldAnswer | undefined {
  let value: unknown;
  try {
    value = typeof text === "string" ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
  if (!is_record(value)) return undefined;
  const { seq, used, edit, start, end, backward, mode, pending, note } = value;
  const whole = (each: unknown): each is number => Number.isSafeInteger(each) && (each as number) >= 0;
  if (seq !== sent.seq || !whole(used) || used > sent.keys || !whole(start) || !whole(end) || (backward !== 0 && backward !== 1)) return undefined;
  if (!(VIM_FIELD_MODES as readonly unknown[]).includes(mode)) return undefined;
  if (!Array.isArray(pending) || pending.length > MAX_PENDING_KEYS || !pending.every((key) => is_key_token(key) && key.length <= MAX_PENDING_TOKEN_CHARS)) return undefined;
  if (note !== undefined && (typeof note !== "string" || note === "" || note.length > MAX_VIM_FIELD_NOTE_CHARS || /[\p{Cc}\p{Cf}]/u.test(note))) return undefined;
  let length = sent.text.length;
  if (edit !== undefined) {
    if (!Array.isArray(edit) || edit.length !== 3 || !whole(edit[0]) || !whole(edit[1]) || edit[0] > edit[1] || edit[1] > sent.text.length || !is_vim_field_insert(edit[2])) return undefined;
    length += edit[2].length - (edit[1] - edit[0]);
    if (length > MAX_VIM_FIELD_TEXT) return undefined;
  }
  if (start > end || end > length) return undefined;
  return { seq, used, ...(edit !== undefined && { edit: [edit[0], edit[1], edit[2]] as [number, number, string] }), start, end, backward, mode: mode as VimFieldMode, pending: [...(pending as string[])], ...(note !== undefined && { note }) };
}

// The state's keys of a vim session in a search box, from the keymap. `enter` starts one (`vim.enter` of insert mode), and with `escape` the insert mode's `mode.escape` keys start one too (`vim_on_escape`). `leave` ends an insert or the session (`mode.escape` of vim mode). `chords` are the chords the vim mode binds to a `vim.*` command, which the module takes besides every plain key.
export type VimFieldKeys = { escape: boolean; enter: string[]; leave: string[]; chords: string[] };
const is_key_list = (value: unknown): value is string[] => Array.isArray(value) && value.length <= MAX_VIM_FIELD_STATE_KEYS && value.every(is_key_token);
export function vim_field_keys_of(value: unknown): VimFieldKeys | undefined {
  if (!is_record(value) || typeof value.escape !== "boolean" || !is_key_list(value.enter) || !is_key_list(value.leave) || !is_key_list(value.chords)) return undefined;
  return { escape: value.escape, enter: [...value.enter], leave: [...value.leave], chords: [...value.chords] };
}

// A plain loop, because `every` skips the holes of a sparse array and `undefined` is a scalar the count check accepts.
function is_every_count(list: unknown[]): boolean {
  for (let index = 0; index < list.length; index++) if (typeof list[index] !== "number" || arg_problem("notice_count", list[index]) !== undefined) return false;
  return true;
}
function arg_problem(kind: ArgKind, value: unknown): string | undefined {
  if (kind === "devtools_keys") return devtools_keys_problem(value);
  if (kind === "devtools_visual_keys") return devtools_visual_keys_problem(value);
  if (kind === "text") return typeof value === "string" ? undefined : "must be text";
  if (kind === "axis") return value === "x" || value === "y" ? undefined : "must be x or y";
  if (kind === "region") return PANE_REGIONS.some((region) => region === value) ? undefined : `must be one of ${PANE_REGIONS.join(", ")}`;
  if (kind === "sidebar_panel") return SIDEBAR_PANELS.some((panel) => panel === value) ? undefined : `must be one of ${SIDEBAR_PANELS.join(", ")}`;
  if (kind === "addon_id") return is_addon_id(value) ? undefined : "must be an add-on id";
  if (kind === "chat_prompt") return CHAT_PROMPTS.some((prompt) => prompt === value) ? undefined : `must be one of ${CHAT_PROMPTS.join(", ")}`;
  if (kind === "document_uuid") return typeof value === "string" && new RegExp(DOCUMENT_UUID_PATTERN).test(value) ? undefined : "must be a document id";
  if (kind === "bundle") return BUNDLE_NAMES.some((name) => name === value) ? undefined : "must be a bundle of DesertFox";
  if (kind === "chat_text") return is_chat_text(value) ? undefined : "must be plain text of at most 8192 characters";
  if (kind === "direction") return PANE_DIRECTIONS.some((direction) => direction === value) ? undefined : `must be one of ${PANE_DIRECTIONS.join(", ")}`;
  if (kind === "focus_direction") return PANE_FOCUS_DIRECTIONS.some((direction) => direction === value) ? undefined : `must be one of ${PANE_FOCUS_DIRECTIONS.join(", ")}`;
  if (kind === "resize_axis") return PANE_RESIZE_AXES.some((axis) => axis === value) ? undefined : `must be one of ${PANE_RESIZE_AXES.join(", ")}`;
  if (kind === "move_direction") return PANE_MOVE_DIRECTIONS.some((direction) => direction === value) ? undefined : `must be one of ${PANE_MOVE_DIRECTIONS.join(", ")}`;
  if (kind === "page_hint_action") return PAGE_HINT_ACTIONS.some((action) => action === value) ? undefined : `must be one of ${PAGE_HINT_ACTIONS.join(", ")}`;
  if (kind === "page_hint_filter") return value === undefined || PAGE_HINT_FILTERS.some((filter) => filter === value) ? undefined : `must be one of ${PAGE_HINT_FILTERS.join(", ")}`;
  if (kind === "field_direction") return FIELD_DIRECTIONS.some((each) => each === value) ? undefined : `must be one of ${FIELD_DIRECTIONS.join(", ")}`;
  if (kind === "heading_direction") return HEADING_DIRECTIONS.some((each) => each === value) ? undefined : `must be one of ${HEADING_DIRECTIONS.join(", ")}`;
  if (kind === "align_position") return ALIGN_POSITIONS.some((each) => each === value) ? undefined : `must be one of ${ALIGN_POSITIONS.join(", ")}`;
  if (kind === "mark_add_key") return typeof value === "string" && MARK_ADD_KEY.test(value) ? undefined : "must be one letter";
  if (kind === "mark_jump_key") return typeof value === "string" && MARK_JUMP_KEY.test(value) ? undefined : "must be one letter or a previous-position key";
  if (kind === "jump_direction") return JUMP_DIRECTIONS.some((each) => each === value) ? undefined : `must be one of ${JUMP_DIRECTIONS.join(", ")}`;
  if (kind === "position_op") return POSITION_OPS.some((each) => each === value) ? undefined : `must be one of ${POSITION_OPS.join(", ")}`;
  if (kind === "start_mode") return START_MODES.some((mode) => mode === value) ? undefined : `must be one of ${START_MODES.join(", ")}`;
  if (kind === "module_mode") return MODULE_MODES.some((mode) => mode === value) ? undefined : `must be one of ${MODULE_MODES.join(", ")}`;
  if (kind === "firefox_page") return MODULE_FIREFOX_PAGES.some((page) => page === value) ? undefined : "must be a page from the list";
  if (kind === "visual_mode") return VISUAL_REPORT_MODES.some((mode) => mode === value) ? undefined : `must be one of ${VISUAL_REPORT_MODES.join(", ")}`;
  if (kind === "macro_mode") return MACRO_MODES.some((mode) => mode === value) ? undefined : `must be one of ${MACRO_MODES.join(", ")}`;
  if (kind === "optional_open_where") return value === undefined || FIREFOX_PAGE_WHERE.some((where) => where === value) ? undefined : `must be one of ${FIREFOX_PAGE_WHERE.join(", ")}`;
  if (kind === "optional_text") return value === undefined || typeof value === "string" ? undefined : "must be text";
  if (kind === "media_action") return MODULE_MEDIA_ACTIONS.some((action) => action === value) ? undefined : `must be one of ${MODULE_MEDIA_ACTIONS.join(", ")}`;
  if (kind === "media_value") return value === undefined || MODULE_MEDIA_VALUES.some((each) => each === value) ? undefined : `must be one of ${MODULE_MEDIA_VALUES.join(", ")}`;
  if (kind === "zoom_step") return ZOOM_STEPS.some((step) => step === value) ? undefined : `must be one of ${ZOOM_STEPS.join(", ")}`;
  if (kind === "vim_field_place") return VIM_FIELD_PLACES.some((place) => place === value) ? undefined : `must be one of ${VIM_FIELD_PLACES.join(", ")}`;
  if (kind === "vim_field_op") return VIM_FIELD_OPS.some((op) => op === value) ? undefined : `must be one of ${VIM_FIELD_OPS.join(", ")}`;
  if (kind === "vim_field_keys") return is_vim_field_keys(value) ? undefined : `must be at most ${MAX_VIM_FIELD_KEYS} key tokens`;
  if (kind === "vim_field_text") return is_vim_field_text(value) ? undefined : `must be one line of at most ${MAX_VIM_FIELD_TEXT} characters`;
  if (kind === "zoom_times") return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_ZOOM_TIMES ? undefined : `must be a whole number from 1 to ${MAX_ZOOM_TIMES}`;
  if (kind === "history_steps") return Number.isInteger(value) && value !== 0 && Math.abs(value as number) <= MAX_HISTORY_STEPS ? undefined : `must be a whole number that is not 0, at most ${MAX_HISTORY_STEPS} either way`;
  if (kind === "module_notice") return is_notice_id(value) ? undefined : "must be a notice from the list";
  if (kind === "notice_count") return value === undefined || (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_NOTICE_COUNT) ? undefined : `must be a whole number from 0 to ${MAX_NOTICE_COUNT}`;
  if (kind === "notice_counts") return value === undefined || (Array.isArray(value) && value.length <= MAX_NOTICE_COUNTS && is_every_count(value)) ? undefined : `must be at most ${MAX_NOTICE_COUNTS} whole numbers from 0 to ${MAX_NOTICE_COUNT}`;
  if (kind === "optional_int" && value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) return "must be a number";
  if (kind === "step") return Number.isInteger(value) && value !== 0 && Math.abs(value) <= MAX_RESIZE_STEPS ? undefined : `must be a whole number of 1 to ${MAX_RESIZE_STEPS} steps, either way`;
  return (kind === "int" || kind === "optional_int") && !Number.isInteger(value) ? "must be a whole number" : undefined;
}

// Returns the args the command takes, each of the right shape, or the first problem. A name the command does not take is ignored, so a newer extension can add an optional arg.
export function check_module_args(id: ModuleCommandId, args: unknown): Checked<ModuleArgs> {
  const kinds: Record<string, ArgKind> = MODULE_COMMAND_ARGS[id];
  if (!is_record(args)) return bad("args must be a table");
  const picked: ModuleArgs = {};
  for (const [name, kind] of Object.entries(kinds)) {
    const problem = arg_problem(kind, args[name]);
    if (problem !== undefined) return bad(`${id} ${name} ${problem}`);
    picked[name] = args[name] as number | string;
  }
  return { ok: true, value: picked };
}

// A row needs `key`, `id` and the args its command requires. Unknown fields are ignored: the protocol stays backward compatible, and `v` moves only for a breaking change.
function check_key_row(row: unknown): Checked<KeyRow> {
  if (!is_record(row)) return bad("a key row must be a table");
  if (!is_key_token(row.key)) return bad("a key row needs a key token");
  if (!is_module_command_id(row.id)) return bad("a key row names a command the module does not run");
  const args = check_module_args(row.id, row.args);
  if (!args.ok) return args;
  return { ok: true, value: { key: row.key, id: row.id, args: args.value } };
}

// Whether the module runs this native leaf under `token`: a command it knows, with args, a capture and a count rule that fit. The capture child of a branch (`ANY_KEY` in prefix_tree.ts) has the empty token.
function runs_leaf(token: string, leaf: Record<string, unknown>): boolean {
  if (!is_module_command_id(leaf.native)) return false;
  const captured = leaf.capture === undefined ? undefined : CAPTURE_NATIVES[leaf.native];
  if (leaf.capture !== undefined && (captured === undefined || captured.param !== leaf.capture || token !== "")) return false;
  // The captured arg is the module's to fill, so a leaf that carries it as well is dropped.
  if (captured !== undefined && is_record(leaf.args) && Object.hasOwn(leaf.args, captured.param)) return false;
  const checked_args = captured === undefined ? leaf.args : is_record(leaf.args) ? { ...leaf.args, [captured.param]: captured.sample } : leaf.args;
  if (!check_module_args(leaf.native, checked_args).ok) return false;
  const rule = leaf.count_rule;
  return rule === undefined || rule === "repeat" || (is_record(rule) && typeof rule.param === "string" && Object.hasOwn(MODULE_COMMAND_ARGS[leaf.native], rule.param));
}

// The shape of the tree. A native leaf needs only the name of its command here: `kept_tree` drops a leaf the module does not run, so one bad row costs its own key only.
function tree_problem(node: unknown, depth: number): string | undefined {
  if (!is_record(node) || !is_record(node.children)) return "a tree branch needs its children";
  if (depth >= MAX_SEQUENCE_KEYS) return "the tree is too deep";
  for (const [token, child] of Object.entries(node.children)) {
    if (token !== "" && !is_key_token(token)) return "a tree key is not a key token";
    if (child === "forward") continue;
    if (is_record(child) && "native" in child) {
      if (typeof child.native !== "string") return "a native leaf names no command";
      continue;
    }
    const problem = tree_problem(child, depth + 1);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

// The tree without the native leaves the module does not run: a command it does not know (a newer extension's), or args, a capture or a count rule that do not fit.
// A branch that only such leaves filled goes too, as in the core's `tree_without`: an empty prefix would hold its key from the page and run nothing.
function kept_tree(node: ScopeTree): ScopeTree {
  const children = Object.fromEntries(Object.entries(node.children).flatMap(([token, child]): [string, ScopeNode][] => {
    if (typeof child === "string") return [[token, child]];
    if ("native" in child) return runs_leaf(token, child) ? [[token, child]] : [];
    const kept = kept_tree(child);
    const emptied = Object.keys(kept.children).length === 0 && Object.keys(child.children).length > 0;
    return emptied ? [] : [[token, kept]];
  }));
  return { ...node, children };
}

// A list of key paths that is not a list fails the tree. A path in it that is no key path is dropped alone.
function key_paths_problem(paths: unknown, name: string): string | undefined {
  return paths === undefined || Array.isArray(paths) ? undefined : `the ${name} keys are not key paths`;
}
const is_key_path = (path: unknown): path is string => typeof path === "string" && path.split(" ").length <= MAX_SEQUENCE_KEYS && path.split(" ").every(is_key_token);
const kept_paths = (paths: unknown[] | undefined): string[] | undefined => paths?.filter(is_key_path);

export function validate_scope_tree(value: unknown): Checked<ScopeTree> {
  const size = json_bytes(value);
  if (size === undefined) return bad("the tree is not plain data");
  if (size > MAX_TREE_BYTES) return bad("the tree is too large");
  const root = value as { line_keys?: unknown; hint_keys?: unknown; find_keys?: unknown };
  const problem = tree_problem(value, 0) ?? key_paths_problem(root.line_keys, "line") ?? key_paths_problem(root.hint_keys, "hint") ?? key_paths_problem(root.find_keys, "find");
  if (problem !== undefined) return bad(problem);
  const { register_keys, records_keys, records_private_keys, line_keys, hint_keys, find_keys, ...rest } = kept_tree(value as ScopeTree);
  const paths = { line_keys: kept_paths(line_keys), hint_keys: kept_paths(hint_keys), find_keys: kept_paths(find_keys) };
  return { ok: true, value: { ...rest, ...(paths.line_keys && { line_keys: paths.line_keys }), ...(paths.hint_keys && { hint_keys: paths.hint_keys }), ...(paths.find_keys && { find_keys: paths.find_keys }), ...(register_keys === true && { register_keys }), ...(records_keys === true && { records_keys }), ...(records_private_keys === true && { records_private_keys }) } };
}

const is_color = (value: unknown): value is string => typeof value === "string" && /^#[0-9a-fA-F]{3,8}$/.test(value);

// The bar fields a value carries. A field of the wrong shape is left out and never fails the tab, so a bad bar report cannot take the keys down.
export function bar_fields_of(value: Record<string, unknown>): BarFields {
  const fields: BarFields = {};
  const { pending, count, pass, once, site, recording } = value;
  // A longer sequence shows its last keys.
  if (Array.isArray(pending) && pending.length > 0 && pending.length <= MAX_KEY_ROWS && pending.every((key) => is_key_token(key) && key.length <= MAX_PENDING_TOKEN_CHARS)) fields.pending = (pending as string[]).slice(-MAX_PENDING_KEYS);
  if (typeof count === "number" && Number.isInteger(count) && count > 0 && count <= MAX_COUNT) fields.count = count;
  if (pass === true) fields.pass = true;
  if (once === true) fields.once = true;
  if (typeof site === "string" && site.length > 0 && site.length <= MAX_SITE_LABEL_CHARS && !/[\p{Cc}\p{Cf}]/u.test(site)) fields.site = site;
  if (typeof recording === "string" && /^[\p{L}\p{N}"]$/u.test(recording)) fields.recording = recording;
  return fields;
}

// The toast a tab carries, or undefined for anything of the wrong shape. A kind this version does not know is drawn as info.
export function bar_toast_of(value: unknown): BarToast | undefined {
  if (!is_record(value)) return undefined;
  const { id, text, kind, until } = value;
  if (typeof id !== "number" || !Number.isInteger(id) || id < 0 || id > Number.MAX_SAFE_INTEGER) return undefined;
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_TOAST_CHARS || /[\p{Cc}\p{Cf}]/u.test(text)) return undefined;
  if (typeof until !== "number" || !Number.isInteger(until) || until <= 0) return undefined;
  return { id, text, kind: (TOAST_KINDS.includes(kind as string) ? kind : "info") as ToastKind, until };
}

function bar_colors_of(value: unknown): BarColors | undefined {
  if (!is_record(value) || !BAR_ROLES.every((role) => is_color(value[role]))) return undefined;
  return Object.fromEntries([...BAR_ROLES, ...BAR_OPTIONAL_ROLES.filter((role) => is_color(value[role]))].map((role) => [role, value[role]])) as BarColors;
}

// The name of the ui style whose `panels.css` the module reads from the add-on package for its which-key panel. Only a name on the fixed list passes, so the module never builds a path from foreign text. Anything else reads as absent, and the module then draws the Reticle look.
export function ui_style_of(value: unknown): UiStyleName | undefined {
  return UI_STYLE_NAMES.find((name) => name === value);
}

export function bar_theme_of(value: unknown): BarTheme | undefined {
  if (!is_record(value)) return undefined;
  const [dark, light] = [bar_colors_of(value.dark), bar_colors_of(value.light)];
  return dark && light ? { dark, light } : undefined;
}

const widgets_of = (value: unknown): BarWidget[] | undefined =>
  Array.isArray(value) && value.length <= BROWSER_BAR_WIDGETS.length && new Set(value).size === value.length && value.every((item) => (BROWSER_BAR_WIDGETS as readonly unknown[]).includes(item)) ? (value as BarWidget[]) : undefined;

// A bar config needs both lists and the border, else it is left out and the module draws nothing. `mode_style`, `look` and `focus_edge` are optional: a bad value is dropped and the module uses its own default.
export function bar_config_of(value: unknown): BarConfig | undefined {
  if (!is_record(value)) return undefined;
  const [left, right] = [widgets_of(value.left), widgets_of(value.right)];
  if (!left || !right || !(BROWSER_BAR_BORDERS as readonly unknown[]).includes(value.border)) return undefined;
  const mode_style = (BROWSER_BAR_MODE_STYLES as readonly unknown[]).includes(value.mode_style) ? (value.mode_style as BarConfig["mode_style"]) : undefined;
  const look = (BROWSER_BAR_LOOKS as readonly unknown[]).includes(value.look) ? (value.look as BarConfig["look"]) : undefined;
  return { left, right, border: value.border as BarConfig["border"], ...(mode_style && { mode_style }), ...(look && { look }), ...(typeof value.focus_edge === "boolean" && { focus_edge: value.focus_edge }) };
}

// The sidebar table, or undefined when any part of it is bad: then the sidebar has no keys, and the tab and scroll keys stay. A row may not begin another row, because the module would never see the longer one.
// A bad list is left out and the rest of the state stays, as for the sidebar table.
export function normal_once_keys_of(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_NORMAL_ONCE_KEYS || !value.every(is_key_token)) return undefined;
  return [...(value as string[])];
}

export const MAX_PANE_GROUPS = 4;
export function pane_groups_of(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PANE_GROUPS || !value.every(is_key_token)) return undefined;
  return [...(value as string[])];
}

// `sidebar_groups`: up to MAX_SIDEBAR_GROUPS one-key prefixes of the normal tree that hold container keys (`c` and `C` by default). The vertical tab strip makes the focused tab active on the prefix and walks the group like a pane group. An older module ignores the field, and the keys then type nothing there, as before.
export const MAX_SIDEBAR_GROUPS = 4;
export function sidebar_groups_of(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SIDEBAR_GROUPS || !value.every(is_key_token)) return undefined;
  return [...(value as string[])];
}

export function focus_keys_of(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_FOCUS_KEYS || !value.every(is_key_path)) return undefined;
  return [...(value as string[])];
}

// Whether a key path (tokens joined by one space) equals or begins another. The module would never see the longer one.
const one_begins_another = (joined: readonly string[]): boolean => joined.some((keys, index) => joined.some((other, other_index) => other_index !== index && (other === keys || other.startsWith(`${keys} `))));

export function sidebar_keys_of(value: unknown): SidebarKeyRow[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_KEY_ROWS) return undefined;
  const rows: SidebarKeyRow[] = [];
  for (const row of value) {
    if (!is_record(row) || !is_sidebar_command_id(row.id) || !Array.isArray(row.keys) || row.keys.length === 0 || row.keys.length > MAX_SIDEBAR_KEY_TOKENS || !row.keys.every(is_key_token)) return undefined;
    rows.push({ keys: [...(row.keys as string[])], id: row.id });
  }
  const joined = rows.map((row) => row.keys.join(" "));
  if (one_begins_another(joined)) return undefined;
  return rows;
}

// The range table, or undefined when any part is bad: then `v` in the strip starts no range. The rows follow the sidebar table's rules.
export function tab_range_keys_of(value: unknown): TabRangeKeyRow[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_TAB_RANGE_ROWS) return undefined;
  const rows: TabRangeKeyRow[] = [];
  for (const row of value) {
    if (!is_record(row) || !(TAB_RANGE_KEY_KINDS as readonly unknown[]).includes(row.kind) || !Array.isArray(row.keys) || row.keys.length === 0 || row.keys.length > MAX_SIDEBAR_KEY_TOKENS || !row.keys.every(is_key_token)) return undefined;
    rows.push({ keys: [...(row.keys as string[])], kind: row.kind as TabRangeKeyKind, ...(row.line === true && { line: true as const }) });
  }
  const joined = rows.map((row) => row.keys.join(" "));
  if (one_begins_another(joined)) return undefined;
  return rows;
}

// One mode's caret table, or undefined when it is bad: then that mode keeps the module's fixed table, and the other modes keep theirs. A row with an op this version does not know, or with a reserved key (`is_reserved_caret_key`), is skipped, so a newer extension can add ops.
function caret_mode_keys_of(value: unknown): CaretKeyRow[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_HELLO_KEY_ROWS) return undefined;
  const rows: CaretKeyRow[] = [];
  for (const row of value) {
    if (!is_record(row) || typeof row.op !== "string" || !Array.isArray(row.keys) || row.keys.length === 0 || row.keys.length > MAX_SIDEBAR_KEY_TOKENS || !row.keys.every(is_key_token)) return undefined;
    if ((CARET_KEY_OPS as readonly string[]).includes(row.op) && !(row.keys as string[]).some(is_reserved_caret_key)) rows.push({ keys: [...(row.keys as string[])], op: row.op as CaretKeyOp });
  }
  if (one_begins_another(rows.map((row) => row.keys.join(" ")))) return undefined;
  return rows;
}

// The caret tables, or undefined when none is left. A mode the value does not name keeps the fixed table, which is not the same as an empty table: that takes no move key.
export function caret_keys_of(value: unknown): CaretKeys | undefined {
  if (!is_record(value)) return undefined;
  const tables: CaretKeys = {};
  for (const mode of CARET_KEY_MODES) {
    const rows = value[mode] === undefined ? undefined : caret_mode_keys_of(value[mode]);
    if (rows) tables[mode] = rows;
  }
  return Object.keys(tables).length > 0 ? tables : undefined;
}

// The item tables, or undefined when none is left. A bad mode table is dropped alone, and that mode starts with no keys but Escape. A row with an op this version does not know is kept as `none`, so a newer extension's key still stays out of normal mode.
function item_mode_keys_of(value: unknown): ItemKeyRow[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_KEY_ROWS) return undefined;
  const rows: ItemKeyRow[] = [];
  for (const row of value) {
    if (!is_record(row) || typeof row.op !== "string" || !Array.isArray(row.keys) || row.keys.length === 0 || row.keys.length > MAX_SIDEBAR_KEY_TOKENS || !row.keys.every(is_key_token)) return undefined;
    if ((row.keys as string[]).includes("<Escape>")) continue;
    rows.push({ keys: [...(row.keys as string[])], op: (ITEM_KEY_OPS as readonly string[]).includes(row.op) ? (row.op as ItemKeyOp) : "none" });
  }
  return one_begins_another(rows.map((row) => row.keys.join(" "))) ? undefined : rows;
}

export function item_keys_of(value: unknown): ItemKeys | undefined {
  if (!is_record(value)) return undefined;
  const tables: ItemKeys = {};
  for (const mode of ITEM_KEY_MODES) {
    const rows = value[mode] === undefined ? undefined : item_mode_keys_of(value[mode]);
    if (rows) tables[mode] = rows;
  }
  return Object.keys(tables).length > 0 ? tables : undefined;
}

// One keymap mode's rows, or undefined when any is bad: then that surface keeps its fixed keys, and the other modes keep their rows. A row with an op this version does not know is skipped, so its key goes to Firefox and a newer extension can add ops.
function keymap_mode_table_of<M extends KeymapModeName>(name: M, value: unknown): KeymapModeRow<M>[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_KEY_ROWS) return undefined;
  const ops: readonly string[] = KEYMAP_MODE_OPS[name];
  const rows: KeymapModeRow<M>[] = [];
  for (const row of value) {
    if (!is_record(row) || typeof row.op !== "string" || !Array.isArray(row.keys) || row.keys.length === 0 || row.keys.length > MAX_SEQUENCE_KEYS || !row.keys.every(is_key_token)) return undefined;
    if (ops.includes(row.op)) rows.push({ keys: [...(row.keys as string[])], op: row.op as KeymapModeOp<M> });
  }
  return one_begins_another(rows.map((row) => row.keys.join(" "))) ? undefined : rows;
}

// The rows of every keymap mode the value names, or undefined when none is left. A name this version does not know is ignored.
export function keymap_modes_of(value: unknown): KeymapModes | undefined {
  if (!is_record(value)) return undefined;
  const modes: Record<string, unknown> = {};
  for (const name of KEYMAP_MODE_NAMES) {
    const rows = value[name] === undefined ? undefined : keymap_mode_table_of(name, value[name]);
    if (rows) modes[name] = rows;
  }
  return Object.keys(modes).length > 0 ? (modes as KeymapModes) : undefined;
}

// The media mode table, or undefined when any part is bad: then the module starts no media mode. A row with an action or value this version does not know is skipped, so a newer extension can add some. The rows follow the sidebar table's rules.
const is_media_pass_path = (value: unknown): value is string => typeof value === "string" && value.split(" ").length <= MAX_SEQUENCE_KEYS && value.split(" ").every(is_key_token);

export function media_keys_of(value: unknown): MediaKeys | undefined {
  if (!is_record(value) || !Array.isArray(value.rows) || value.rows.length > MAX_MEDIA_KEY_ROWS || !Array.isArray(value.pass) || value.pass.length > MAX_MEDIA_PASS_KEYS || !value.pass.every(is_media_pass_path)) return undefined;
  const rows: MediaKeyRow[] = [];
  for (const row of value.rows) {
    if (!is_record(row) || typeof row.action !== "string" || !Array.isArray(row.keys) || row.keys.length === 0 || row.keys.length > MAX_SIDEBAR_KEY_TOKENS || !row.keys.every(is_key_token)) return undefined;
    if (!(MEDIA_KEY_ACTIONS as readonly string[]).includes(row.action) || (row.value !== undefined && !(MODULE_MEDIA_VALUES as readonly unknown[]).includes(row.value))) continue;
    rows.push({ keys: [...(row.keys as string[])], action: row.action as MediaKeyAction, ...(row.value !== undefined && { value: row.value as MediaKeyValue }) });
  }
  const pass = [...new Set(value.pass as string[])];
  if (one_begins_another(rows.map((row) => row.keys.join(" "))) || one_begins_another(pass) || pass.some((path) => rows.some((row) => row.keys[0] === path.split(" ")[0]))) return undefined;
  return { rows, pass };
}

// The grab mode table, or undefined when any part is bad: then the module keeps its fixed table. A row with an op this version does not know is skipped, so a newer extension can add some. A key may appear once, and Escape is never a row.
export function grab_keys_of(value: unknown): GrabKeyRow[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_GRAB_KEY_ROWS) return undefined;
  const rows: GrabKeyRow[] = [];
  const seen = new Set<string>();
  for (const row of value) {
    if (!is_record(row) || !is_key_token(row.key) || row.key === "<Escape>" || typeof row.op !== "string" || seen.has(row.key)) return undefined;
    seen.add(row.key);
    if ((GRAB_KEY_OPS as readonly string[]).includes(row.op)) rows.push({ key: row.key, op: row.op as GrabKeyOp });
  }
  return rows;
}

const is_insert_key_command_id = (id: unknown): id is InsertKeyCommandId => (INSERT_KEY_COMMAND_IDS as readonly unknown[]).includes(id);

// The insert table, or undefined when any part of it is bad: then the module takes the plain Escape it always took. A row with a command this version does not know is skipped, so a newer extension can add rows. A key may appear once, and no sequence may begin another, so a held key never has two meanings.
export function insert_keys_of(value: unknown): InsertKeyRow[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_INSERT_KEY_ROWS) return undefined;
  const rows: InsertKeyRow[] = [];
  const paths: string[] = [];
  for (const row of value) {
    if (!is_record(row) || typeof row.id !== "string") return undefined;
    const tokens = row.keys === undefined ? [row.key] : row.keys;
    if (row.keys !== undefined && row.key !== undefined) return undefined;
    if (!Array.isArray(tokens) || tokens.length < 1 || tokens.length > MAX_INSERT_SEQUENCE_KEYS || !tokens.every(is_key_token)) return undefined;
    const path = tokens.join(" ");
    if (paths.some((other) => other === path || other.startsWith(`${path} `) || path.startsWith(`${other} `))) return undefined;
    paths.push(path);
    if (!is_insert_key_command_id(row.id)) continue;
    if (tokens.length === 1) rows.push({ key: tokens[0] as string, id: row.id });
    else if ((INSERT_SEQUENCE_COMMAND_IDS as readonly string[]).includes(row.id)) rows.push({ keys: [...(tokens as string[])], id: row.id });
  }
  return rows;
}

// The wait of `timeout`, in ms. Undefined when it is off or bad, and the held keys then wait for the next key.
export const insert_timeout_ms_of = (value: unknown): number | undefined => (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_INSERT_TIMEOUT_MS ? (value as number) : undefined);

// The key token lists of the `hint.browser` bindings, or undefined when any is bad: then no chrome focus starts hints, and the rest of the state stays. No list may begin another, as in the sidebar table.
export function chrome_hint_keys_of(value: unknown): string[][] | undefined {
  if (!Array.isArray(value) || value.length > MAX_CHROME_HINT_BINDINGS) return undefined;
  if (!value.every((keys) => Array.isArray(keys) && keys.length > 0 && keys.length <= MAX_CHROME_HINT_KEY_TOKENS && keys.every(is_key_token))) return undefined;
  const joined = (value as string[][]).map((keys) => keys.join(" "));
  if (one_begins_another(joined)) return undefined;
  return (value as string[][]).map((keys) => [...keys]);
}

// The hint mode key table, or undefined when any row is bad: then the module takes no remapped key and keeps to labels, and the rest of the state stays.
export function hint_mode_keys_of(value: unknown): HintModeKeyRow[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_HINT_MODE_KEYS) return undefined;
  const rows: HintModeKeyRow[] = [];
  for (const row of value) {
    if (!is_record(row) || !is_key_token(row.key) || !(HINT_MODE_KEY_OPS as readonly unknown[]).includes(row.op) || rows.some((kept) => kept.key === row.key)) return undefined;
    rows.push({ key: row.key, op: row.op as HintModeKeyRow["op"] });
  }
  return rows;
}

// The rows of the keymap's `window` table that the module takes in the whole browser window, text fields and Firefox's own UI included. The op list is closed, so a row reaches nothing else, and a row with an op or a direction this version does not know is skipped. A key is one chord with Ctrl or Alt, never a plain character. A bad table is undefined: no chord is taken.
export const WINDOW_KEY_OPS = ["pane.focus_toward"] as const;
export type WindowKeyOp = (typeof WINDOW_KEY_OPS)[number];
export type PaneFocusDirection = (typeof PANE_FOCUS_DIRECTIONS)[number];
export type WindowKeyRow = { key: string; op: WindowKeyOp; direction: PaneFocusDirection };
export const MAX_WINDOW_KEYS = 16;
export function window_keys_of(value: unknown): WindowKeyRow[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_WINDOW_KEYS) return undefined;
  const rows: WindowKeyRow[] = [];
  const seen = new Set<string>();
  for (const row of value) {
    if (!is_record(row) || typeof row.key !== "string" || !is_window_chord(row.key) || seen.has(row.key)) return undefined;
    seen.add(row.key);
    if ((WINDOW_KEY_OPS as readonly unknown[]).includes(row.op) && (PANE_FOCUS_DIRECTIONS as readonly unknown[]).includes(row.direction)) rows.push({ key: row.key, op: row.op as WindowKeyOp, direction: row.direction as PaneFocusDirection });
  }
  return rows;
}

// One line of text the panel shows: no control or format characters (bidi among them), within its limit.
const is_shown_text = (text: unknown, max_chars: number): text is string => typeof text === "string" && text.length <= max_chars && !/[\p{Cc}\p{Cf}]/u.test(text);

const is_workspace_slot = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_WORKSPACE_SLOT;

function which_key_panel_of(value: unknown, max_rows = MAX_WHICH_KEY_ROWS): WhichKeyTablePanel | undefined {
  if (!is_record(value) || !Array.isArray(value.title) || !Array.isArray(value.rows)) return undefined;
  if (value.title.length > MAX_WHICH_KEY_TITLE_PARTS || !value.title.every((part) => is_shown_text(part, MAX_WHICH_KEY_LABEL_CHARS))) return undefined;
  if (value.rows.length === 0 || value.rows.length > max_rows) return undefined;
  const rows: WhichKeyTableRow[] = [];
  for (const row of value.rows) {
    if (!is_record(row) || !is_shown_text(row.keys, MAX_KEY_CHARS) || row.keys === "" || !is_shown_text(row.command, MAX_WHICH_KEY_LABEL_CHARS)) return undefined;
    if (row.more !== undefined && row.more !== true) return undefined;
    if (row.slot !== undefined && !is_workspace_slot(row.slot)) return undefined;
    rows.push({ keys: row.keys, command: row.command, ...(row.more && { more: true as const }), ...(row.slot !== undefined && { slot: row.slot }) });
  }
  return { title: [...(value.title as string[])], rows };
}

// The table, or undefined when any part is bad: the panel then stays away on locked pages, and the keys stay. Unknown fields and panel sets are dropped.
export function which_key_table_of(value: unknown): WhichKeyTable | undefined {
  if (!is_record(value) || !is_record(value.panels)) return undefined;
  if ((json_bytes(value) ?? Number.POSITIVE_INFINITY) > MAX_WHICH_KEY_BYTES) return undefined;
  const { delay_ms, skip, border } = value;
  if (typeof delay_ms !== "number" || !Number.isInteger(delay_ms) || delay_ms < 0 || delay_ms > MAX_WHICH_KEY_DELAY_MS) return undefined;
  if (!(WHICH_KEY_BORDERS as readonly unknown[]).includes(border)) return undefined;
  if (skip !== undefined && !(Array.isArray(skip) && skip.length <= MAX_WHICH_KEY_SKIP && skip.every((typed) => is_shown_text(typed, MAX_KEY_CHARS * MAX_SEQUENCE_KEYS)))) return undefined;
  const panels = which_key_panels_of(value.panels, MAX_WHICH_KEY_PANELS);
  if (!panels) return undefined;
  let modes: WhichKeyTable["modes"];
  if (value.modes !== undefined) {
    if (!is_record(value.modes)) return undefined;
    modes = {};
    for (const source of WHICH_KEY_MODE_SOURCES) {
      if (value.modes[source] === undefined) continue;
      const set = which_key_panels_of(value.modes[source], MAX_WHICH_KEY_MODE_PANELS);
      if (!set) return undefined;
      modes[source] = set;
    }
  }
  const root = value.root === undefined ? undefined : which_key_panel_of(value.root, MAX_WHICH_KEY_ROOT_ROWS);
  if (value.root !== undefined && !root) return undefined;
  const hint = value.hint === undefined ? undefined : which_key_panel_of(value.hint);
  if (value.hint !== undefined && !hint) return undefined;
  let keymap_modes: WhichKeyTable["keymap_modes"];
  if (value.keymap_modes !== undefined) {
    if (!is_record(value.keymap_modes)) return undefined;
    keymap_modes = {};
    for (const name of WHICH_KEY_LIST_MODES) {
      const given = value.keymap_modes[name];
      if (given === undefined) continue;
      const mode_panels = is_record(given) ? which_key_panels_of(given.panels, MAX_WHICH_KEY_MODE_PANELS) : undefined;
      const mode_root = is_record(given) && given.root !== undefined ? which_key_panel_of(given.root) : undefined;
      if (!mode_panels || (is_record(given) && given.root !== undefined && !mode_root)) return undefined;
      keymap_modes[name] = { panels: mode_panels, ...(mode_root && { root: mode_root }) };
    }
  }
  return { delay_ms, ...(skip !== undefined && skip.length > 0 && { skip: [...(skip as string[])] }), border: border as WhichKeyBorder, panels, ...(root && { root }), ...(hint && { hint }), ...(modes && Object.keys(modes).length > 0 && { modes }), ...(keymap_modes && Object.keys(keymap_modes).length > 0 && { keymap_modes }) };
}

// Panels keyed by path, or undefined when any is bad. A path is a key path with no capture key, which the module could never match.
function which_key_panels_of(value: unknown, max_panels: number): Record<string, WhichKeyTablePanel> | undefined {
  if (!is_record(value)) return undefined;
  const paths = Object.keys(value);
  if (paths.length > max_panels) return undefined;
  const panels: Record<string, WhichKeyTablePanel> = {};
  for (const path of paths) {
    const tokens = path.split(" ");
    if (tokens.length > MAX_SEQUENCE_KEYS || !tokens.every(is_key_token)) return undefined;
    const panel = which_key_panel_of(value[path]);
    if (!panel) return undefined;
    // Defined, not assigned, so a `__proto__` path stays a key and sets no prototype.
    Object.defineProperty(panels, path, { value: panel, enumerable: true, writable: true, configurable: true });
  }
  return panels;
}

// Each entry that fails is left out and its pages keep the global tree, the keys the module took before site rules reached about: pages. Entries past the cap are left out too.
export function address_trees_of(value: unknown): AddressTree[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kept = value.slice(0, MAX_ADDRESS_TREES).flatMap((entry): AddressTree[] => {
    if (!is_record(entry) || !Array.isArray(entry.sites) || entry.sites.length === 0 || entry.sites.length > MAX_ADDRESS_TREE_SITES) return [];
    if (!entry.sites.every((site) => typeof site === "string" && about_pattern_of(site) !== undefined)) return [];
    const tree = validate_scope_tree(entry.tree);
    return tree.ok ? [{ sites: entry.sites as string[], tree: tree.value, ...(entry.off === true && { off: true as const }) }] : [];
  });
  return kept.length > 0 ? kept : undefined;
}

export function validate_module_state(value: unknown): Checked<ModuleState> {
  if (!is_record(value)) return bad("state must be a table");
  if (value.v !== BROWSER_MODULE_PROTOCOL_VERSION) return bad("state has another protocol version");
  if (typeof value.enabled !== "boolean") return bad("enabled must be true or false");
  if (value.blur_on_load !== undefined && typeof value.blur_on_load !== "boolean") return bad("blur_on_load must be true or false");
  if (!Array.isArray(value.keys) || value.keys.length > MAX_KEY_ROWS) return bad(`keys must be a list of at most ${MAX_KEY_ROWS} rows`);
  const keys: KeyRow[] = [];
  const seen = new Set<string>();
  for (const row of value.keys) {
    const checked = check_key_row(row);
    if (!checked.ok) return checked;
    if (seen.has(checked.value.key)) return bad("a key appears twice");
    seen.add(checked.value.key);
    keys.push(checked.value);
  }
  // `tabs` is optional. A tab that is not listed is in normal mode and not live (`tab_state_in`): a locked page has no tab record, so absence is the usual case there. The same holds for a tab past MAX_STATE_TABS.
  if (value.tabs !== undefined && !is_record(value.tabs)) return bad("tabs must be a table");
  const given_tabs = value.tabs ?? {};
  const tab_ids = Object.keys(given_tabs);
  if (tab_ids.length > MAX_STATE_TABS) return bad("too many tabs");
  const tabs: Record<string, TabState> = {};
  for (const id of tab_ids) {
    const tab = given_tabs[id];
    if (!/^\d{1,10}$/.test(id)) return bad("a tab id must be a number");
    if (!is_record(tab) || typeof tab.live !== "boolean" || !(MODES as readonly unknown[]).includes(tab.mode) && !(VIM_BADGE_MODES as readonly unknown[]).includes(tab.mode)) return bad("a tab needs a mode and a live mark");
    const toast = bar_toast_of(tab.toast);
    tabs[id] = { mode: tab.mode as BadgeMode, live: tab.live, ...bar_fields_of(tab), ...(toast && { toast }) };
  }
  // The theme is optional and a bad one is left out, as the bar fields are.
  const bar_theme = bar_theme_of(value.bar_theme);
  const ui_style = ui_style_of(value.ui_style);
  const bar = bar_config_of(value.bar);
  // A tree of the wrong shape fails the state, as a bad key row does: the module must not take keys from half a tree. A leaf or a path it does not run is dropped alone (`kept_tree`).
  const tree = value.tree === undefined ? undefined : validate_scope_tree(value.tree);
  if (tree && !tree.ok) return tree;
  const address_trees = address_trees_of(value.address_trees);
  const sidebar_keys = sidebar_keys_of(value.sidebar_keys);
  const chrome_hint_keys = chrome_hint_keys_of(value.chrome_hint_keys);
  const which_key = which_key_table_of(value.which_key);
  const normal_once_keys = normal_once_keys_of(value.normal_once_keys);
  const focus_keys = focus_keys_of(value.focus_keys);
  const pane_groups = pane_groups_of(value.pane_groups);
  const sidebar_groups = sidebar_groups_of(value.sidebar_groups);
  const insert_keys = insert_keys_of(value.insert_keys);
  const insert_timeout_ms = insert_timeout_ms_of(value.insert_timeout_ms);
  const vim_field = vim_field_keys_of(value.vim_field);
  const hint_mode_keys = hint_mode_keys_of(value.hint_mode_keys);
  const tab_range_keys = tab_range_keys_of(value.tab_range_keys);
  const caret_keys = caret_keys_of(value.caret_keys);
  const media_keys = media_keys_of(value.media_keys);
  const grab_keys = grab_keys_of(value.grab_keys);
  const grab_step_px = (GRAB_STEPS_PX as readonly unknown[]).includes(value.grab_step_px) ? (value.grab_step_px as number) : undefined;
  const item_keys = item_keys_of(value.item_keys);
  const keymap_modes = keymap_modes_of(value.keymap_modes);
  const replay = replay_of(value.replay);
  const window_keys = window_keys_of(value.window_keys);
  const surfaces = surfaces_of(value.surfaces);
  return { ok: true, value: { v: value.v, enabled: value.enabled, keys, tabs, ...(bar_theme && { bar_theme }), ...(ui_style && { ui_style }), ...(bar && { bar }), ...(value.blur_on_load === undefined ? {} : { blur_on_load: value.blur_on_load }), ...(value.relative_tab_numbers === true && { relative_tab_numbers: true as const }), ...(tree && { tree: tree.value }), ...(address_trees && { address_trees }), ...(sidebar_keys && { sidebar_keys }), ...(chrome_hint_keys && { chrome_hint_keys }), ...(value.page_hints === true && { page_hints: true as const }), ...(value.hint_reload === true && { hint_reload: true as const }), ...(which_key && { which_key }), ...(normal_once_keys && { normal_once_keys }), ...(focus_keys && { focus_keys }), ...(pane_groups && { pane_groups }), ...(sidebar_groups && { sidebar_groups }), ...(insert_keys && { insert_keys }), ...(insert_timeout_ms !== undefined && { insert_timeout_ms }), ...(hint_mode_keys && { hint_mode_keys }), ...(tab_range_keys && { tab_range_keys }), ...(caret_keys && { caret_keys }), ...(media_keys && { media_keys }), ...(grab_step_px !== undefined && { grab_step_px }), ...(grab_keys && { grab_keys }), ...(item_keys && { item_keys }), ...(keymap_modes && { keymap_modes }), ...(replay && { replay }), ...(window_keys && { window_keys }), ...(surfaces && { surfaces }), ...(vim_field && { vim_field }) } };
}

// The panels' entries, or undefined for a field of the wrong shape or past the cap. A bad entry is left out, as a bad bar field is.
export function surfaces_of(value: unknown): Record<string, SurfaceState> | undefined {
  if (!is_record(value) || Object.keys(value).length > MAX_STATE_SURFACES) return undefined;
  const surfaces: Record<string, SurfaceState> = {};
  for (const [id, entry] of Object.entries(value)) {
    if (!/^[1-9]\d{0,15}$/.test(id) || !Number.isSafeInteger(Number(id)) || !is_record(entry) || !(MODES as readonly unknown[]).includes(entry.mode) && !(VIM_BADGE_MODES as readonly unknown[]).includes(entry.mode)) continue;
    const { pending, count, pass, once } = bar_fields_of(entry);
    const list = Number.isSafeInteger(entry.list) && (entry.list as number) > 0 ? (entry.list as number) : undefined;
    const raw = entry.reported;
    const reported = is_record(raw) && (MODES as readonly unknown[]).includes(raw.mode) ? { mode: raw.mode as Mode, ...((VIM_BADGE_MODES as readonly unknown[]).includes(raw.badge) && { badge: raw.badge as VimBadgeMode }) } : undefined;
    surfaces[id] = { mode: entry.mode as BadgeMode, ...(pending && { pending }), ...(count && { count }), ...(pass && { pass }), ...(once && { once }), ...(list && { list }), ...(reported && { reported }) };
  }
  return Object.keys(surfaces).length > 0 ? surfaces : undefined;
}

// The known part names of a hello's `off`, each once. A value that is not a list reads as empty, so a newer module can add parts.
const hello_parts_of = (value: unknown): ModulePart[] => (Array.isArray(value) ? (Object.keys(MODULE_FEATURES) as ModulePart[]).filter((part) => value.includes(part)) : []);

// What the module writes. The value comes from chrome code, so the extension treats it as foreign input: a size cap first, then the fields it reads. An older or newer module may send more fields, which are ignored.
export function validate_module_hello(value: unknown): Checked<ModuleHello> {
  if (!is_record(value)) return bad("hello must be a table");
  let size: number;
  try {
    size = new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return bad("hello is not plain data");
  }
  if (size > MAX_HELLO_BYTES) return bad(`hello is ${size} bytes, over the ${MAX_HELLO_BYTES} byte cap: a browser module newer than this DesertFox sends more, so update DesertFox`);
  if (typeof value.v !== "number" || !Number.isInteger(value.v)) return bad("v must be a whole number");
  const version = value.module_version;
  if (typeof version !== "string" || version.length === 0 || version.length > MAX_MODULE_VERSION_CHARS || /[\p{Cc}\p{Cf}]/u.test(version)) return bad("module_version must be text of 1 to 32 characters");
  const level = hello_level_of(value.level);
  const off = hello_parts_of(value.off);
  return { ok: true, value: { v: value.v, module_version: version, ...(level !== undefined && { level }), ...(off.length > 0 && { off }) } };
}

// What the settings page shows. `waiting`: no valid hello yet.
// `level` is the hello's module level, when it says one, and `off` the parts that do not run.
// `takes_window_keys` says the module takes the keymap's `window` table, for the lists that show keys, and `moves_in_devtools` that it does so inside DevTools too.
export type ModuleStatus = { result: "waiting" } | { result: "matched" | "mismatch"; module_version: string; module_v: number; level?: number; off?: ModulePart[]; takes_window_keys?: true; moves_in_devtools?: true } | { result: "invalid"; problem: string };

export const takes_window_keys = (status: ModuleStatus | undefined): boolean => status?.result === "matched" && status.takes_window_keys === true;
export const moves_in_devtools = (status: ModuleStatus | undefined): boolean => status?.result === "matched" && status.moves_in_devtools === true;

// The hello feature a style needs on top of `which_key_ui_style`, for the styles added after level 5. A module without it reads the name as unknown and draws Reticle, so the state names such a style only to a module that says the feature. A style with no row here needs the base feature alone.
export const UI_STYLE_FEATURES: Partial<Record<UiStyleName, HelloFeature>> = { terminal: "which_key_ui_style_terminal", modern: "which_key_ui_style_modern" };

// Whether the module draws the which-key look of this style from the packaged ui_styles files.
export function module_reads_style(hello: Pick<ModuleHello, "level" | "off"> | undefined, name: UiStyleName): boolean {
  const needs = UI_STYLE_FEATURES[name];
  return has_hello_feature(hello, "which_key_ui_style") && (needs === undefined || has_hello_feature(hello, needs));
}

export function status_of_hello(hello: unknown): ModuleStatus {
  if (hello === undefined) return { result: "waiting" };
  const checked = validate_module_hello(hello);
  if (!checked.ok) return { result: "invalid", problem: checked.problem };
  const matched = checked.value.v === BROWSER_MODULE_PROTOCOL_VERSION;
  return { result: matched ? "matched" : "mismatch", module_version: checked.value.module_version, module_v: checked.value.v, ...(checked.value.level !== undefined && { level: checked.value.level }), ...(checked.value.off && { off: checked.value.off }), ...(matched && module_takes_window_keys(checked.value) && { takes_window_keys: true as const, moves_in_devtools: true as const }) };
}

// The two-way messages for later pieces. Either side may start a call. Each side owns one key and is its only writer: chrome writes the from-module list, the extension writes the from-extension list. A list holds at most MAX_MESSAGES messages and `message_list_bytes` of its kinds, newest last, and its writer rewrites it whole. A reader ignores a message it has already seen (by id) and any field it does not know, so a rewrite is safe and an older reader still parses a newer message.
// A message is a request `{ v, id, kind, args }` or a reply `{ v, reply_to, ok, error? }`. A `kind` comes from a fixed allow list per direction, with the shape of its args. A request carries typed commands only, never code, selectors or URLs for the module to run. The page kinds carry message text that the module hands on between the background and DesertFox's own code in a locked page, and never reads. Later pieces add kinds and nothing else.
// A kind row gives the shape of its args and whether the sender expects a reply. A push has `reply: false`: the receiver runs it and says nothing.
// `max_bytes` is the size limit of one message of the kind, as JSON. A kind without it keeps the size of a whole default list. No kind goes past MAX_KIND_BYTES: bulk data goes in a snapshot (below), and a chunked message is refused.
// `max_age_ms` bounds how old a request of the kind may be when it is read (DEFAULT_MAX_AGE_MS when absent), so a key the user pressed long ago never runs late.
// `scrub` marks a kind whose request and answer carry the text of a field. The module drops such a request from its list once it has the answer, in its next write. The extension takes the `value` out of such an answer in its next write and keeps the bare `reply_to`, so the request still counts as answered. A push of the kind ends the field's session: the extension then takes the value out of every such answer at once. On a request of the extension it marks an answer that holds typed keys: the extension takes the request back once it read the answer, and the module then drops the answer from its list. A background that starts also takes every such request that an earlier background left, except those it wrote itself, so the module drops those answers too.
export type KindRow = { args: Record<string, ArgKind>; reply: boolean; max_bytes?: number; max_age_ms?: number; scrub?: true };
export type KindTable = Record<string, KindRow>;
export const MAX_KIND_BYTES = 64 * 1024;
// Room for the envelopes of the other messages beside the largest one.
export const MESSAGE_ENVELOPE_BYTES = 512;
// The calls of the in-page DesertFox on a locked page (`locked_shim.ts`, `background/browser_module_rpc.ts`). `message` and the reply's `value` are JSON text that chrome relays as it is. `tab_id` is a fact chrome reads, never a field of the page's message.
export const PAGE_TEXT_BYTES = MAX_KIND_BYTES;
const PAGE_MAX_AGE_MS = 10000;
const PAGE_GONE_BYTES = 256;
const PAGE_GONE_MAX_AGE_MS = 60000;
const PANE_CALL_BYTES = 256;
// The envelope and a 128-character add-on id.
const ADDON_PANEL_CALL_BYTES = 512;
// The `sidebar_panel.list` reply: at most MAX_ADDON_PANELS rows of an id and a title cut to MAX_ADDON_PANEL_TITLE_CHARS, as JSON text inside a reply.
const ADDON_PANEL_LIST_BYTES = 16384;
// MAX_CHAT_TEXT_CHARS characters at up to 4 bytes each, with the escapes of line breaks and the envelope.
const CHAT_ASK_BYTES = MAX_CHAT_TEXT_CHARS * 4 + MESSAGE_ENVELOPE_BYTES + 512;
const RUN_BYTES = 512;
// Six candidate rows of two key tokens each, with the envelope. The extension checks the `rows` text against this less MESSAGE_ENVELOPE_BYTES before it sends, so a long remap stops the replay with a reason, not a size error.
const MODE_REPLAY_BYTES = 1024;
// 1000 characters at up to 4 bytes each, with the escapes and the envelope of the reply.
const SELECTION_REPLY_BYTES = 8192;
// The command text a prompt key prints, with a selection or clipboard text it may take.
const ADDRESS_BAR_BYTES = 4096;
const PANEL_CALL_BYTES = 256;
// The search text of a find: at most MAX_FIND_CHARS (find_line.ts) characters at up to 6 bytes each as JSON escapes, with the envelope.
const FIND_BYTES = 2048;
// The text of a register that `register.read` carries: 2000 characters at up to 4 bytes each, with the escapes and the envelope of the reply.
export const REGISTER_TEXT_CHARS = 2000;
const REGISTER_REPLY_BYTES = 10240;
// A request or answer of a search box session: its MAX_VIM_FIELD_TEXT characters at up to 4 bytes each with their escapes, with the keys, the note and the envelope.
const VIM_FIELD_BYTES = 6144;
// One row per workspace slot up to MAX_WORKSPACE_SLOT, each a label of MAX_WHICH_KEY_LABEL_CHARS at up to 4 bytes per character once the value text is escaped twice, with its fields and the envelope.
const WORKSPACE_ROWS_BYTES = 12288;
// A position request carries a mark key, a count and two offsets. Its reply is the offset to scroll to.
const POSITION_BYTES = 512;
// The headings list (`browser_module_headings.ts`) fits this with room for escapes.
const HEADINGS_REPLY_BYTES = 49_152;
// The hints over Firefox's own UI. The module sends target ids and boxes in parts and the extension sends label rows in parts, each part JSON text within this. The module reads only ids it collected in the session and labels of hint letters.
export const CHROME_HINT_PART_BYTES = 4096;
// The most parts a session's targets or one draw may come in. The module keeps the same number.
export const CHROME_HINT_MAX_PARTS = 32;
// A push (`reply: false`) may run twice, because a push leaves no trace once the extension restarts and the module rewrites its list. A push handler gives the same result when run twice. A kind that cannot meet that uses `reply: true`, which the extension answers once.
// A page call and a push each get their answer as the reply's `value` (a `PageAnswer`).
export const MODULE_TO_EXTENSION_KINDS: KindTable = {
  // A message of the page for the background. `document_id` names one attach of the page code (the module counts them), so a call from a document that a load left is refused, and a page that Back restores from the cache attaches again under a new id. A page waits on its first calls while it starts, so they may be older than the default.
  // `addon` is 1 for a document of another add-on, as chrome read it at the attach. A module that leaves it out runs no page code there.
  // `surface` is set for a sidebar panel (`surface_kind` 1) or popup (2) of another add-on: the `browserId` of its `<browser>`. `tab_id` is then the tab its window shows, `address` the add-on's origin with a slash and no path, and `surface_private` 1 for a private window, else 0. Chrome reads all of them, the page none.
  page_call: { args: { tab_id: "int", document_id: "int", message: "text", addon: "optional_int", surface: "optional_int", surface_kind: "optional_int", surface_private: "optional_int", address: "optional_text" }, reply: true, max_bytes: PAGE_TEXT_BYTES, max_age_ms: PAGE_MAX_AGE_MS },
  // Chrome's word that the page code of `document_id` ended: its document hid or went away. A late one only ends a lock that already ended, so it keeps a long age.
  // With `surface`, `tab_id` is -1.
  page_gone: { args: { tab_id: "int", document_id: "int", surface: "optional_int" }, reply: false, max_bytes: PAGE_GONE_BYTES, max_age_ms: PAGE_GONE_MAX_AGE_MS },
  // A forward leaf of the tree matched: `keys` holds the tokens of its path, joined by one space, and `count` the typed count or 0 for none. `repeat` is 1 for the repeat of a held key, which the router records as one press (`repeat` on its request); an older module sends none. The background matches the keys again against its own tree and runs the binding in the active tab. Chrome names no tab.
  run: { args: { keys: "text", count: "int", repeat: "optional_int" }, reply: true, max_bytes: RUN_BYTES },
  // One part of a session's targets: `targets` is a list of [id, left, top, width, height] in CSS pixels.
  // `first`: the count of leading rows, over all parts in order, that take the shortest labels in the order sent, before the rest in reading order (the controls of a woken media player). Every part may carry it, and the extension reads it from part 0. A module that sends none, or a value that is no whole number from 0 to the row count, gets reading order throughout.
  "chrome_hints.targets": { args: { session: "int", part: "int", parts: "int", targets: "text", read: "optional_int", first: "optional_int" }, reply: false, max_bytes: CHROME_HINT_PART_BYTES },
  // A key typed while the labels show. `seq` counts up per session, so a key read twice runs once. `key` is the event's key, and `token` the key as a key row names it (`<S-Tab>`, `<Space>`), which an older module leaves out.
  "chrome_hints.key": { args: { session: "int", seq: "int", key: "text", token: "optional_text", read: "optional_int" }, reply: false, max_bytes: PANE_CALL_BYTES },
  // One part of the texts of a session's targets, for text mode: `texts` is a list of [id, text], each text at most CHROME_HINT_TEXT_CHARS with no control or format character. A target with no text has no row.
  "chrome_hints.texts": { args: { session: "int", part: "int", parts: "int", texts: "text", read: "optional_int" }, reply: false, max_bytes: CHROME_HINT_PART_BYTES },
  // The session ended in chrome: Escape, a click, the window left the front or closed, or no labels came. `empty` is 1 when a start that woke a media player and found no target waited for the late read and found none either: the extension then says "Nothing to hint here".
  "chrome_hints.end": { args: { session: "int", empty: "optional_int" }, reply: false, max_bytes: PANE_CALL_BYTES },
  // The user typed a `hint.browser` binding with the focus in a dialog, the Library, Page Info or an open panel. `start` is a token the module made for that key in that window. A reply, so a start read twice runs once.
  "chrome_hints.want": { args: { start: "int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // The user typed the `hints.start` key in DevTools. `ask` is a token the module made for that key, and the module drops the keys typed until the labels show. A reply, as for `chrome_hints.want`, so an ask read twice runs once and never clears the session it started. The session's targets, keys and end come on the chrome_hints rows.
  "devtools_hints.ask": { args: { ask: "int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // The user typed the `cmdline.open` key in DevTools. `tab_id` is the tab the toolbox inspects, read by chrome from the toolbox address and the tab list, never from DevTools content. It is absent when chrome cannot map the toolbox to a tab, and the extension then refuses with a notice. A reply, so an ask read twice opens one panel.
  "devtools_cmdline.ask": { args: { tab_id: "optional_int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // The user typed the find key (`sidebar.filter`) in the vertical tab strip. `tab_id` is the selected tab of the window, read by chrome. The extension opens the command line panel as a strip find line over that tab, or refuses with a notice. A refused kind or reply makes the module open Firefox's all tabs panel as before.
  "strip_find.ask": { args: { tab_id: "int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // The user typed n or N in the strip. `result` is the Finder's code (0 found, 1 none, 2 wrapped), `current` the place of the focused match and `total` the count of matches. The extension shows the same toast as a page find. A push: it presses no key.
  "strip_find.report": { args: { tab_id: "int", result: "int", current: "int", total: "int" }, reply: false, max_bytes: PANE_CALL_BYTES },
  // The user typed `sidebar.close_item` on the last shown or the last unpinned tab of a window that hides others, or again on a tab it asked for. `tab_id` is that tab, read by chrome. The extension shows another workspace if there is one and closes the tab itself. The module closes the tab only when the reply says that the kind is unknown.
  "tab_close.ask": { args: { tab_id: "int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // The user typed a hint key on one of Firefox's own pages that the module labels. `start` is a token the module made for that key, as for `chrome_hints.want`. `keys` holds the tokens of the hint leaf's path, joined by one space, and `count` the typed count or 0, which a page session ignores. The extension matches the keys against its own tree and names the action, or refuses. The session's targets, keys and end come on the chrome_hints rows.
  "page_hints.want": { args: { start: "int", keys: "text", count: "int" }, reply: true, max_bytes: RUN_BYTES },
  // The module's caret or visual mode of a tab changed (`normal` when it ended). The extension shows it in the bar's badge for a tab with no DesertFox page code, and forgets it when the tab closes.
  "visual.report": { args: { tab_id: "int", mode: "visual_mode" }, reply: false, max_bytes: PANE_CALL_BYTES },
  // An action the module ran on the tab `tab_id` (a fact chrome reads) asks for a toast there, as the same action shows on a web page. `notice` names a fixed text and `n` its count, and `ns` up to MAX_NOTICE_COUNTS more numbers for a notice that shows several (`media_info`). An older extension refuses the kind and shows nothing, and the module ignores that refusal, as it waits on no reply to a push.
  "notice.show": { args: { tab_id: "int", notice: "module_notice", n: "notice_count", ns: "notice_counts" }, reply: false, max_bytes: PANE_CALL_BYTES },
  // The strip's tab range (`tab_range_keys`). `tab_range.start` carries the keys of the `sidebar.visual` row, once the module has made the focused tab the active one. `tab_range.key` carries the keys of a row of the range table. The background matches the keys again in the `sidebar` or the `tab_visual` tree and runs the range commands in the active tab. A reply, so the module learns whether the start or the action ran. An older extension refuses both kinds, but it writes no range table, so no module sends them.
  // `focus_tab_id` is set only by a `sidebar.drop` start (`strip_drop`): the tab the strip's focus is on, or for a group label row any tab of that group, with `focus_label` 1 to say the row is the label. The extension reads the selection and the order itself, and takes the id as a destination only after it finds it among the tabs of the active window.
  "tab_range.start": { args: { keys: "text", focus_tab_id: "optional_int", focus_label: "optional_int" }, reply: true, max_bytes: RUN_BYTES },
  "tab_range.key": { args: { keys: "text" }, reply: true, max_bytes: RUN_BYTES },
  // `<C-r>` in a text field: the register `name` (one key, which the extension checks again) of the tab `tab_id` (a fact chrome reads). The reply value is the register's text, cleaned and capped by the extension (`REGISTER_TEXT_CHARS`), and a refusal for a macro, an empty or an unknown register. The text goes into the field the user typed in and nowhere else.
  "register.read": { args: { tab_id: "int", name: "text" }, reply: true, max_bytes: REGISTER_REPLY_BYTES },
  // A mark or jump key on a page with no DesertFox page code (`m`, `'`, `]'`, `<C-o>` and the rest, see `POSITION_OPS`). `tab_id` is a fact chrome reads, and the extension reads the tab's address itself, so no address crosses. `left` and `top` are the page's scroll offset in whole pixels. `key` is the mark's letter for `mark.set` and `mark.jump`, and `steps` the count for the others. The reply value is JSON text `{"left":0,"top":0}` of where to scroll, or none when the key moves nothing here. The extension checks every field again, caps the rate and refuses what the store refuses.
  page_position: { args: { tab_id: "int", op: "position_op", key: "optional_text", steps: "optional_int", left: "int", top: "int" }, reply: true, max_bytes: POSITION_BYTES },
  // A native leaf ran on the tab `tab_id` (a fact chrome reads, before the leaf ran) while the tree says `records_keys` or `records_private_keys` for the window's privacy. `keys` holds the tokens of its path, a captured key last, and `count` the typed count or 0. The extension matches the keys again against its own keymap and records the leaf's steps, never anything the message names. A push: only a copy read again after a background restart, within the default age, records twice.
  "macro.step": { args: { keys: "text", count: "int", tab_id: "int" }, reply: false, max_bytes: RUN_BYTES },
  // A key of the module's own mode `mode` ran on the tab `tab_id` (a fact chrome reads), under the same recording flags as `macro.step`. `keys` holds the tokens of the mode's key row, and `count` the typed count or 0. The extension records the leaf of its own keymap's `mode` at those keys, and only for keys that are a row of the table it sent for that mode. A kind of its own, not a field of `macro.step`: an older extension ignores an unknown arg, and would record `l` of the media mode as the normal key `l`, but drops an unknown kind.
  "macro.mode_step": { args: { mode: "macro_mode", keys: "text", count: "int", tab_id: "int" }, reply: false, max_bytes: RUN_BYTES },
  // Escape on the tab `tab_id` (a fact chrome reads) while the state's `replay` lists it. The extension stops the replay only when it reached that tab. A reply, so a copy read again after a restart cannot stop a later replay.
  "macro.replay_stop": { args: { tab_id: "int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // The first key of a sequence on a locked page, while the which-key table has `slot` rows. `tab_id` is the selected tab of the window, read by chrome. The reply value is JSON text of `WorkspaceSlotRow`s, the workspaces of that window as the page's `w` panel shows them, and `[]` for a private tab. The module checks each field again and keeps the table's own rows on a refusal, a bad reply or none, as an older extension gives.
  "workspaces.read": { args: { tab_id: "int" }, reply: true, max_bytes: WORKSPACE_ROWS_BYTES },
  // A batch of keys of a vim session in a search box of the history or bookmarks sidebar (`place`), typed in its normal, visual or Replace mode, or Escape from its insert (`op` `back`). `tab_id` is the selected tab of the window, read by chrome, and only its window and privacy count. `session` is the module's number for the session, which only rises, and `seq` counts its requests from 1. `text`, `start`, `end` and `backward` are the box's text and selection, and `max_length` its limit or -1. The module sends one request at a time. The reply value is the JSON text of a `VimFieldAnswer`.
  "vim_field.keys": { args: { tab_id: "int", place: "vim_field_place", session: "int", seq: "int", op: "vim_field_op", keys: "vim_field_keys", text: "vim_field_text", start: "int", end: "int", backward: "int", max_length: "int" }, reply: true, max_bytes: VIM_FIELD_BYTES, max_age_ms: VIM_FIELD_ANSWER_MS, scrub: true },
  // The session ended in the module: Escape to the list, the focus left the box, no answer came, or the module turned off. The extension drops the session's stored text. A late one never ends a newer session, so it keeps a long age.
  "vim_field.end": { args: { session: "int" }, reply: false, max_bytes: PANE_CALL_BYTES, max_age_ms: PAGE_GONE_MAX_AGE_MS, scrub: true },
};
export const SIDEBAR_ONCE_KIND = "sidebar.normal_once";
export const HELD_KEYS_TAKE_KIND = "held_keys.take";
// The text a line key's hold gives a line that opens without the module's panel.
export const MAX_HELD_KEY_CHARS = 32;

// The keys typed while the command line panel opens, as key tokens joined by one space. Sent only to a module whose hello says `cmdline_keys`, and only for the page of the open panel that `panel` names by its key. The module gives them once.
export const LINE_KEYS_TAKE_KIND = "cmdline_panel.take_keys";
// More than a fast typist reaches in the 1.5 s the module holds the keys. A longer hold drops its later keys.
export const MAX_LINE_KEYS = 64;
const LINE_KEYS_BYTES = 2048;
// The module's answer, foreign input. One bad token drops them all, because a line that runs the rest would run something the user did not type.
export function line_keys_of(value: string | undefined): string[] {
  const tokens = value ? value.split(" ") : [];
  return tokens.length <= MAX_LINE_KEYS && tokens.every(is_key_token) ? tokens : [];
}
export const EXTENSION_TO_MODULE_KINDS: KindTable = {
  // A message of the background for the page, in place of `tabs.sendMessage`. `document_id` is the attach the tab's lock names, and the module refuses the push when another document holds the tab, so a push sent before a reload never reaches the next document. It is optional, so an older extension that sends none still reaches the tab's page.
  // With `surface`, `tab_id` is -1 and `document_id` is set, so a module that does not know the arg finds no tab.
  page_push: { args: { tab_id: "int", document_id: "optional_int", message: "text", surface: "optional_int" }, reply: true, max_bytes: PAGE_TEXT_BYTES, max_age_ms: PAGE_MAX_AGE_MS },
  // The pane calls change the window, so each expects a reply: the module answers with its refusal text when it cannot do the call. A resize step is 5 percent of the area around the pane. Each message is tiny, so one limit covers all.
  "pane.split_new_tab": { args: {}, reply: true, max_bytes: PANE_CALL_BYTES },
  "pane.split_next_tab": { args: {}, reply: true, max_bytes: PANE_CALL_BYTES },
  "pane.unsplit": { args: {}, reply: true, max_bytes: PANE_CALL_BYTES },
  "pane.close_both": { args: {}, reply: true, max_bytes: PANE_CALL_BYTES },
  "pane.resize": { args: { steps: "step" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // The module reads which pane has the focus when the resize runs. A module from before it refuses the kind, and the extension then sends `pane.resize`, so no hello feature gates it.
  "pane.resize_focused": { args: { axis: "resize_axis", steps: "step" }, reply: true, max_bytes: PANE_CALL_BYTES },
  "pane.focus_region": { args: { region: "region" }, reply: true, max_bytes: PANE_CALL_BYTES },
  "pane.focus_direction": { args: { direction: "direction" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // A module from before it refuses the kind, and the extension then sends the call it knew. So no hello feature gates it.
  "pane.focus_toward": { args: { direction: "focus_direction" }, reply: true, max_bytes: PANE_CALL_BYTES },
  "pane.equalize": { args: {}, reply: true, max_bytes: PANE_CALL_BYTES },
  // Sent only to a module whose hello says `pane_moves`. The module reads where the focus is when the move runs, so the request names only the direction.
  "pane.move": { args: { direction: "move_direction" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // No hello feature says a module knows these: an older one refuses the kind, and the extension says so.
  "sidebar_panel.toggle": { args: { panel: "sidebar_panel" }, reply: true, max_bytes: PANE_CALL_BYTES },
  "sidebar_panel.close": { args: {}, reply: true, max_bytes: PANE_CALL_BYTES },
  // Sent only to a module whose hello says `addon_panels`. `addon` is an add-on id. The module scans its sidebar table for the entry that add-on owns, so no request can name a built-in panel or any other key.
  "sidebar_panel.toggle_addon": { args: { addon: "addon_id" }, reply: true, max_bytes: ADDON_PANEL_CALL_BYTES },
  // The add-ons that have a sidebar panel in the focused window, as JSON text `[{id, title}]`. Foreign text: `parse_addon_panels` bounds it. Sent only to a module whose hello says `addon_panels`.
  "sidebar_panel.list": { args: {}, reply: true, max_bytes: ADDON_PANEL_LIST_BYTES },
  // Sent only to a module whose hello says `chat_ask`. The module hands `text` to Firefox's chatbot as the selection of the prompt `prompt` names, in the focused window, and answers once the call has started. Firefox sends the text to the provider the user chose. The text is data: the module never reads it as code or an address.
  // `tab_id` names the tab that asked. The module refuses when that tab is no longer the selected tab of the focused window, as for `address_bar.open`.
  "ai_chat.ask": { args: { prompt: "chat_prompt", text: "chat_text", tab_id: "optional_int" }, reply: true, max_bytes: CHAT_ASK_BYTES },
  // The three requests about the page of Firefox's AI chatbot sidebar, sent only to a module whose hello says `chat_page`. Firefox runs `content.js` there itself, but the page is in no tab, so the extension cannot load a bundle into it.
  // `document` is the `documentId` of the page's own message. The module finds the chatbot's <browser> itself and only compares the id with the document shown there, so no request can name another page. Nothing here is an address, code or a selector.
  // The reply value of `find` is JSON text: `surface` (the <browser>'s `browserId`), `window_id` (the extension's id of its window) and `private`.
  "chat_page.find": { args: { document: "document_uuid" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // The module builds the file's address from the extension's own base address. A second load of a bundle into the same document answers as the first did and runs nothing.
  "chat_page.load": { args: { document: "document_uuid", bundle: "bundle", retry: "optional_int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // `hidden` is 1 to hide the browser's caret in a focused email or number field, where vim mode draws its own, and 0 to show it again. The style sheet is the module's own.
  "chat_page.caret": { args: { document: "document_uuid", hidden: "int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // A key asks for a value and the tab has no command line: the module opens the address bar of the active window with `df ` and `text` typed in. The text is the printed command, which the user reads and edits there. The module only puts it in the field.
  // `tab_id` names the tab that asked. The module refuses when that tab is no longer the selected tab of the focused window, so the text never lands in a window the user switched to. An older extension leaves it out.
  "address_bar.open": { args: { text: "text", tab_id: "optional_int" }, reply: true, max_bytes: ADDRESS_BAR_BYTES },
  // The command line on a locked page: the module opens DesertFox's own `cmdline.html` in a panel over the tab, at a fixed address with the extension's principal. It refuses when `tab_id` is no longer the selected tab of its window, so a late request never opens over another page.
  // `place` is `bottom`, `top` or `center` (PLACEMENTS), sent only to a module whose hello says `cmdline_place`: an older module refuses an arg it does not know. The module reads it as foreign input, and anything else means the bottom.
  "cmdline_panel.open": { args: { tab_id: "int", strip: "optional_int", place: "optional_text" }, reply: true, max_bytes: PANEL_CALL_BYTES },
  "cmdline_panel.take_keys": { args: { panel: "document_uuid" }, reply: true, max_bytes: LINE_KEYS_BYTES, scrub: true },
  // Starts a session in the window, which must be in front. `colors` is JSON text of the theme's dark and light hex colors, or "". The reply refuses when there is nothing to hint.
  "chrome_hints.collect": { args: { session: "int", window_id: "int", colors: "text" }, reply: true, max_bytes: 1024 },
  // Starts a session where the user typed the binding, for a `chrome_hints.want`. The module takes its own `start` token once, while fresh, and only in the window that made it, so this names no window.
  "chrome_hints.collect_here": { args: { session: "int", start: "int", colors: "text" }, reply: true, max_bytes: 1024 },
  // One part of the labels to show: `labels` is a list of [id, label]. Only a draw whose parts all came shows, and it replaces the one before.
  // In text mode `query` is the typed text and `active` the id Enter picks. `key_line` is 1 when the hint key line shows (the `hint_key_line` setting). An older module ignores all three. `rapid` (0 or 1, only to a module with `rt`) says whether the key line shows the Space words and which.
  "chrome_hints.draw": { args: { session: "int", gen: "int", part: "int", parts: "int", typed: "text", labels: "text", query: "optional_text", active: "optional_int", key_line: "optional_int", rapid: "optional_int", read: "optional_int", reload: "optional_int" }, reply: false, max_bytes: CHROME_HINT_PART_BYTES },
  // Runs the target's fixed action. The reply refuses an id of another session and a target that is gone or moved. `rapid` (only to a module with `rt`, on a `background` or `yank` page session) is 1 when the session stays open after this pick and 0 when this pick ends it: the extension holds the Space toggle, so the module follows it at each pick.
  "chrome_hints.pick": { args: { session: "int", id: "int", rapid: "optional_int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // Ends the session in chrome. The extension sends it after a failed collect, whose lost reply can hide a session that started.
  "chrome_hints.clear": { args: { session: "int" }, reply: false, max_bytes: PANE_CALL_BYTES },
  // The user typed `r` in the session: the module reads the targets again and sends them with this `read`, a number above each read before it. Only to a module with `hint_reload`. The reply value is "sent", or "none" where the session has no reload or a newer key came.
  "chrome_hints.reload": { args: { session: "int", read: "int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // Starts a session on the page where the user typed the hint key, for a `page_hints.want`. The module takes its own `start` token once, while fresh, and only with that page still shown in that window. `action` comes from the fixed list. `filter` and `rapid` go only to a module with `hb`. Draw, pick and clear go on the chrome_hints rows.
  "page_hints.collect": { args: { session: "int", start: "int", action: "page_hint_action", colors: "text", filter: "page_hint_filter", rapid: "optional_int" }, reply: true, max_bytes: 1024 },
  // Asks for the start token of a typed `hint` line (only to a module with `cmdline_hints`). The module mints it, once and while fresh, only when the tab is the selected one of the window in front and its page is one the hints label. The reply value is the token as a number in text, which `page_hints.collect` takes as its `start`.
  "page_hints.start_line": { args: { tab_id: "int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // Starts a mode on the tab where the user typed a `:mode` line (only to a module with `mode_start`). The module waits for the line's panel to close, focuses the page, then runs the command a key of that mode runs, only while the tab is the selected one of the window in front. The reply says whether the mode started.
  "mode.start": { args: { tab_id: "int", mode: "start_mode" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // The DevTools key table, pushed after each matched hello, since the module keeps it in memory only. A module without DevTools code refuses the kind, and one that never got it claims no key in DevTools.
  // A day to be read, not the default 2 s: the push sets a table rather than pressing a key, so a late one does no harm, and a dropped one leaves DevTools keys off until the next hello.
  "devtools.keys": { args: { keys: "devtools_keys" }, reply: false, max_bytes: 1024, max_age_ms: 86_400_000 },
  // Hints over DevTools, for a `devtools_hints.ask`: the module takes its own `ask` token once, while fresh, and only with the focus still in DevTools. Draw, pick and clear match the chrome_hints rows, apart so that the file that holds a DevTools session gets them.
  "devtools_hints.collect": { args: { session: "int", ask: "int", colors: "text" }, reply: true, max_bytes: 1024 },
  // Same rows as chrome_hints (a test holds them equal). A DevTools session never has the rapid toggle, so the DevTools file neither sends nor reads `rapid`.
  "devtools_hints.draw": { args: { session: "int", gen: "int", part: "int", parts: "int", typed: "text", labels: "text", query: "optional_text", active: "optional_int", key_line: "optional_int", rapid: "optional_int", read: "optional_int", reload: "optional_int" }, reply: false, max_bytes: CHROME_HINT_PART_BYTES },
  "devtools_hints.pick": { args: { session: "int", id: "int", rapid: "optional_int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  "devtools_hints.clear": { args: { session: "int" }, reply: false, max_bytes: PANE_CALL_BYTES },
  // Only to a session whose keys name their read.
  "devtools_hints.reload": { args: { session: "int", read: "int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // The keys of visual mode in DevTools, pushed with the key table and kept the same way. Each row maps a key to an op from the closed list, so the module moves and copies only the user's own selection. No text, selector or range comes or goes.
  "devtools.visual_keys": { args: { keys: "devtools_visual_keys" }, reply: false, max_bytes: 1024, max_age_ms: 86_400_000 },
  // Opens one Firefox page from the fixed list, sent only to a module whose hello says `firefox_pages`. The module builds the address from its own table, so no address, query or fragment crosses the channel.
  // `tab_id` names the tab that asked, as for `address_bar.open`: the page opens in that tab's window, and `here` replaces that tab only while it is still the selected tab. A reply, because an open read twice must open once.
  "firefox_page.open": { args: { page: "firefox_page", where: "optional_open_where", tab_id: "optional_int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // The text selected on a parent-process about: page, where no content script runs, as the reply value. The module caps and cleans it too, and the extension checks it again. An older module refuses the kind and the extension reads no selection there.
  "selection.read": { args: { tab_id: "int" }, reply: true, max_bytes: SELECTION_REPLY_BYTES },
  // `<A-o>` (`mode.normal_once`) with the focus in Firefox's own sidebar, sent whenever the module is on, with no hello feature. The module checks that the focus of the window in front is in the sidebar, then holds that window's next key sequence and runs it from the tree. It refuses anywhere else, and an older module refuses the unknown kind: either way the page's own arm acts. No arg: the module reads the focus itself.
  "sidebar.normal_once": { args: {}, reply: true, max_bytes: PANE_CALL_BYTES },
  // After a one-shot key in the sidebar that opens the command line in a page with DesertFox's page code: the reply value is the text typed while the line opened, kept by the module's line hold (at most 32 characters, control and format characters dropped), once. The extension appends it to the line's text. An older module refuses the kind, which reads as no text.
  "held_keys.take": { args: {}, reply: true, max_bytes: PANE_CALL_BYTES, scrub: true },
  // The web links of a page where DesertFox's page code does not run, for `copy.page_links`. `scope` is "page" or "viewport", which the module checks. The reply value is JSON text of [address, text] pairs, capped by the module and checked again by the extension (browser_module_page_links.ts). The one kind whose reply carries addresses: they are only copied, and the request names no address.
  "page_links.read": { args: { tab_id: "int", scope: "text" }, reply: true, max_bytes: MAX_KIND_BYTES },
  // The rect of the whole page where DesertFox's page code does not run, for `pC`. The reply value is JSON text of four numbers (browser_module_page_box.ts), and no text, address or selector crosses. `session` and `id` name the box of one hint target. A module that reads no such box must know both and refuse them: one that drops them as unknown answers with the whole page.
  "page_box.read": { args: { tab_id: "int", session: "optional_int", id: "optional_int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // Opens Firefox's own context menu at a point of a web page, as a right click does. Only to a module whose hello says `context_menu`. `frame_id` is 0 for the top frame, else the frame's id from the extension's frame lists, and `x` and `y` are CSS px in that frame's own viewport. The module sends the event in the process that holds the frame, so a frame of another site works. It refuses a tab that is not the selected one, a frame outside that tab, a point outside the frame's viewport and a frame whose document changed between the module's own read and the event. It cannot see a change before the request arrives, so the request is short-lived (`max_age_ms`) and the sender checks the page again after the answer. Those refusals come from checks made before the event goes out. Every answer after the module's own timeout, or with no valid word from the frame's process, is the one error "The frame did not confirm": the event may already have been sent, so the sender must not fall back to a synthetic menu. No selector, address or code crosses.
  "context_menu.open": { args: { tab_id: "int", frame_id: "int", x: "number", y: "number" }, reply: true, max_bytes: PANE_CALL_BYTES, max_age_ms: 1000 },
  // Plain-text find through Firefox's Finder on the selected tab, for a tab the page code does not serve. `text` is data, never a pattern or an address. `backwards` is 1 for a search up the page, else 0. The reply value is JSON text of whole numbers (`result`, `current`, `total`, `limit`), checked again by the extension. A private tab is refused. An older module refuses the kind and the extension says so.
  "find.search": { args: { tab_id: "int", text: "text", backwards: "int" }, reply: true, max_bytes: FIND_BYTES },
  // n and N: the module repeats the window's last search the way it started, or the other way with `reverse` 1. The module keeps the text and the direction, so nothing but the tab and the turn crosses.
  "find.again": { args: { tab_id: "int", reverse: "int" }, reply: true, max_bytes: PANEL_CALL_BYTES },
  // The strip find, only to a module with `strip_find`: the module matches `text` (data, never a pattern) against the titles and addresses of the vertical strip's tabs in the window of `tab_id`. `step` is 0 for a key typed in the line (the matches highlight), 1 for Enter (the first match takes the strip's focus) and 2 for Escape (the highlight clears and the text stays for n and N). The reply value is the find's JSON text of whole numbers, as for `find.search`. A private window is refused.
  "strip_find.search": { args: { tab_id: "int", text: "text", step: "int" }, reply: true, max_bytes: FIND_BYTES },
  // The headings of a page for the command line list of `sh`: the reply value is JSON text of `[level, text]` pairs in page order, capped by the module and checked again by the extension. It also makes the module's snapshot, which `page_heading.go` indexes.
  "page_headings.read": { args: { tab_id: "int" }, reply: true, max_bytes: HEADINGS_REPLY_BYTES },
  // Scrolls the heading at `index` (from 0) of the snapshot the last `page_headings.read` made, as `heading` does on a page with page code. The reply refuses a missing snapshot, an index past it and a heading that left the page.
  "page_heading.go": { args: { tab_id: "int", index: "int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // A media key in Reader View, whose page code cannot reach the video: the module runs `media.act` on the tab's top frame and refuses any page but Reader View. `gesture` is 1 for a key the user typed on the page, and only then may a play or a picture-in-picture count as user input. The reply value is a `media_` notice (`media_notice_of`).
  "media.apply": { args: { tab_id: "int", action: "media_action", value: "media_value", times: "optional_int", gesture: "optional_int" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // Zooms the PDF viewer of the selected tab, which `tabs.setZoom` does not reach. An older module refuses the kind.
  "zoom.apply": { args: { tab_id: "int", step: "zoom_step", times: "zoom_times" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // Jumps the tab's session history by `steps` entries (negative is back), clamped to its first and last entry, for a module whose hello says `history_jump`. The reply refuses a tab that is gone, a window the module may not act in and a tab with no session history to read.
  "page_history.go": { args: { tab_id: "int", steps: "history_steps" }, reply: true, max_bytes: PANE_CALL_BYTES },
  // One step of a macro replay on the selected tab `tab_id` with no page code, for a module whose hello says `macro_replay`. `keys` are the tokens of a key path the extension found for the step in its own keymap for the page, a captured key last, and `count` the step's count or 0. The module matches them against its own tree for the tab and runs only a native leaf, with no `macro.step` report. The reply refuses a tab that is gone or not selected and keys that reach no native leaf there.
  "macro.replay_step": { args: { tab_id: "int", keys: "text", count: "int" }, reply: true, max_bytes: RUN_BYTES },
  // One step of a macro replay on the selected tab `tab_id` that no normal key runs there, for a module whose hello says `macro_mode_keys`. `rows` holds one `mode:keys` line per mode whose key row runs the step (`mode_replay_rows_text`), because a mode the module entered may not have reached the extension yet. The module runs the row of the mode it holds the tab in, with the count, and refuses when it holds the tab in none of them. It sends no `macro.mode_step`.
  "macro.mode_replay_step": { args: { tab_id: "int", rows: "text", count: "int" }, reply: true, max_bytes: MODE_REPLAY_BYTES },
};
// The `rows` text of `macro.mode_replay_step`: a line per mode, the mode name, a colon and the row's key tokens joined by one space. A key token holds no white space, so a line break parts the rows.
export const mode_replay_rows_text = (rows: readonly { mode: MacroMode; keys: readonly string[] }[]): string => rows.map(({ mode, keys }) => `${mode}:${keys.join(" ")}`).join("\n");

// The module core's fixed refusal of a request whose arg has the wrong shape (`checked_message` in browser_module/desertfox-browser.js). An older module that knows the kind but not a newer value of an arg answers with it.
export const wrong_shape_refusal = (kind: string, arg: string): string => `${kind} ${arg} has the wrong shape`;

// The byte cap of a whole list of a direction: room for two of its largest messages and the envelopes beside them, so a full-size message survives the next write.
export const message_list_bytes = (kinds: KindTable): number => Math.max(MAX_MESSAGE_LIST_BYTES, ...Object.values(kinds).map((row) => 2 * kind_bytes(row))) + MESSAGE_ENVELOPE_BYTES;
const kind_bytes = (row: KindRow): number => Math.min(row.max_bytes ?? MAX_MESSAGE_LIST_BYTES, MAX_KIND_BYTES);

// A reply's `value` fits the limit of the kind it answers. Its writer checks that limit. A reader, which does not know the kind, checks the ceiling.
export const reply_fits = (reply: ModuleReply, request_kind: KindRow): boolean => (json_bytes(reply) ?? Number.POSITIVE_INFINITY) <= kind_bytes(request_kind);

// The size of a value as JSON text, or undefined when it is not plain data (a cycle, a BigInt).
export function json_bytes(value: unknown): number | undefined {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? undefined : new TextEncoder().encode(text).length;
  } catch {
    return undefined;
  }
}

export const DEFAULT_MAX_AGE_MS = 2000;

// `sent_at` is ms since the epoch. A request from an older writer has none and is never too old.
export type ModuleRequest = { v: number; id: string; kind: string; args: ModuleArgs; sent_at?: number };
// `value` is optional JSON text. An older reader ignores it.
export type ModuleReply = { v: number; reply_to: string; ok: boolean; error?: string; value?: string };
export type ModuleMessage = ModuleRequest | ModuleReply;
export const is_reply = (message: ModuleMessage): message is ModuleReply => "reply_to" in message;

// One message against a direction's kinds. A request of a kind not in the list, or with bad args, is a problem.
export function validate_message(value: unknown, kinds: KindTable): Checked<ModuleMessage> {
  if (!is_record(value)) return bad("a message must be a table");
  if (value.v !== BROWSER_MODULE_PROTOCOL_VERSION) return bad("a message has another protocol version");
  if (value.reply_to !== undefined) {
    if (!is_message_id(value.reply_to)) return bad("reply_to must be a message id");
    if (typeof value.ok !== "boolean") return bad("ok must be true or false");
    if (value.error !== undefined && (typeof value.error !== "string" || value.error.length > MAX_ERROR_CHARS)) return bad("error must be short text");
    if (value.value !== undefined && (typeof value.value !== "string" || (json_bytes(value) ?? Number.POSITIVE_INFINITY) > MAX_KIND_BYTES)) return bad("value must be text within the size limit");
    return { ok: true, value: { v: value.v, reply_to: value.reply_to, ok: value.ok, ...(value.error === undefined ? {} : { error: value.error.replace(/[\p{Cc}\p{Cf}]/gu, "") }), ...(value.value === undefined ? {} : { value: value.value }) } };
  }
  if (!is_message_id(value.id)) return bad("a request needs an id of 1 to 32 letters, digits, - or _");
  if (typeof value.kind !== "string" || !Object.hasOwn(kinds, value.kind)) return bad("the kind is not on the allow list");
  if ((json_bytes(value) ?? Number.POSITIVE_INFINITY) > kind_bytes(kinds[value.kind]!)) return bad(`a ${value.kind} message is over its size limit`);
  if (value.sent_at !== undefined && (typeof value.sent_at !== "number" || !Number.isSafeInteger(value.sent_at) || value.sent_at < 0)) return bad("sent_at must be whole ms since the epoch");
  const given = value.args ?? {};
  if (!is_record(given)) return bad("args must be a table");
  const args: ModuleArgs = {};
  for (const [name, kind] of Object.entries(kinds[value.kind]!.args)) {
    const problem = arg_problem(kind, given[name]);
    if (problem !== undefined) return bad(`${value.kind} ${name} ${problem}`);
    if (given[name] !== undefined) args[name] = kind === "devtools_keys" ? devtools_rows_of(given[name]) : kind === "devtools_visual_keys" ? devtools_visual_rows_of(given[name]) : (kind === "notice_counts" ? [...(given[name] as number[])] : (given[name] as number | string));
  }
  return { ok: true, value: { v: value.v, id: value.id, kind: value.kind, args, ...(value.sent_at === undefined ? {} : { sent_at: value.sent_at }) } };
}

// A request older than its kind allows at `now`. A clock that went back counts as fresh.
export const is_too_old = (request: ModuleRequest, kinds: KindTable, now: number): boolean =>
  request.sent_at !== undefined && now - request.sent_at > (kinds[request.kind]?.max_age_ms ?? DEFAULT_MAX_AGE_MS);

// `refused` names each request that failed its check, still had a usable id and either names no listed kind or expects a reply, so its reader can answer with an error. A push that fails its check is dropped. A message with no usable id, or of another version, is dropped without a word.
export type MessageList = { messages: ModuleMessage[]; refused: { id: string; error: string }[] };

// A whole list from foreign or own storage: a size cap, a count cap, then message by message. The list fails only when it is not a list or is too big. A bad message is skipped and never takes a good one down.
// With `now`, a request that is too old is dropped as well, and refused when it expects a reply. The writer's own read of its list passes no `now`.
export function validate_message_list(value: unknown, kinds: KindTable, now?: number): Checked<MessageList> {
  if (!Array.isArray(value)) return bad("a message list must be a list");
  if (value.length > MAX_MESSAGES) return bad("a message list holds too many messages");
  const size = json_bytes(value);
  if (size === undefined) return bad("a message list is not plain data");
  if (size > message_list_bytes(kinds)) return bad("a message list is too large");
  const list: MessageList = { messages: [], refused: [] };
  for (const item of value) {
    const checked = validate_message(item, kinds);
    if (checked.ok && now !== undefined && !is_reply(checked.value) && is_too_old(checked.value, kinds, now)) {
      if (kinds[checked.value.kind]!.reply) list.refused.push({ id: checked.value.id, error: "the request is too old" });
    } else if (checked.ok) list.messages.push(checked.value);
    else if (is_record(item) && item.v === BROWSER_MODULE_PROTOCOL_VERSION && item.reply_to === undefined && is_message_id(item.id) && (typeof item.kind !== "string" || !Object.hasOwn(kinds, item.kind) || kinds[item.kind]!.reply)) list.refused.push({ id: item.id, error: checked.problem.slice(0, MAX_ERROR_CHARS) });
  }
  return { ok: true, value: list };
}

// Where a message of the in-page DesertFox goes on a locked page (`src/content/locked_shim.ts`). The background takes a `page_call` only of a `background` type. `module`: the module answers it (a bundle load). `snapshot`: the shim answers from a snapshot. `refused`: it needs a real content script, the command line page, or would run user code with the page's privilege (snippets).
// A new message type does not compile until it has a row here.
export type LockedRoute = "background" | "module" | "snapshot" | "refused";
export const LOCKED_PAGE_ROUTES = {
  run: "background",
  mode_changed: "background",
  bar_state: "background",
  leave_tab_insert: "background",
  load_bundle: "module",
  // The shim answers the panel of normal mode with no prefix from its snapshot, and sends the rest.
  list_keys: "background",
  read_repeat_preview: "background",
  issue_cmdline_ticket: "background",
  relay: "background",
  frame_cue: "background",
  open_cmdline: "background",
  open_panel_cmdline: "refused",
  take_panel_keys: "refused",
  close_panel_cmdline: "refused",
  record_cmdline: "refused",
  complete_items: "refused",
  open_help: "background",
  record_step: "background",
  read_keymap: "snapshot",
  // The shim resolves the keymap snapshot itself and asks for what a snapshot cannot hold.
  read_keymap_state: "background",
  replay_end: "background",
  replay_stop: "background",
  find_scan: "background",
  image_action: "background",
  context_menu_pick: "background",
  inspect_pick: "refused",
  read_hint_selectors: "background",
  read_strip_patterns: "background",
  register_read: "background",
  register_write: "background",
  register_yank: "background",
  mark_set: "background",
  mark_jump: "background",
  mark_step: "background",
  jump_push: "background",
  jump_step: "background",
  jump_leave: "background",
  editor_open: "background",
  hint_frames_start: "background",
  hint_frames_report: "background",
  hint_frames_typed: "background",
  hint_frames_pick: "background",
  hint_frames_end: "background",
  hint_frames_unhover: "background",
  media_pin: "refused",
  field_caret: "refused",
  quality_report: "refused",
  quality_probe: "refused",
  record_timing: "background",
  snippet_run: "refused",
} as const satisfies Record<keyof ContentRequests, LockedRoute>;

export const locked_route_of = (type: unknown): LockedRoute => (typeof type === "string" && Object.hasOwn(LOCKED_PAGE_ROUTES, type) ? LOCKED_PAGE_ROUTES[type as keyof typeof LOCKED_PAGE_ROUTES] : "refused");

// The JSON text in the `value` of a reply to `page_call` or `page_push`: `{ value }`, `{}` for no answer, or `{ error }` when the handler failed.
export type PageAnswer = { value?: unknown; error?: string };

// Read-only data the in-page DesertFox needs whole, too big for a message: one key per part, written by the extension and rewritten when the part changes. The module reads each once and again on `storage.onChanged`, and never on a key press.
// A snapshot is `{ v, value? }`. Every field but `v` is optional, and a reader ignores fields it does not know.
// `surfaces`, on the config part alone, names the kinds of surface the module may attach to. Absent means none, so a newer module attaches nothing under an older extension. Only the module reads it: `validate_snapshot` drops it.
export type SnapshotPart = "keymap" | "config" | "theme" | "which_key";
export type Snapshot = { v: number; value?: unknown; surfaces?: readonly string[] };
// No part goes past this, whatever its own cap.
export const MAX_SNAPSHOT_BYTES = 512 * 1024;

type SnapshotRow = { key: string; max_bytes: number; value_ok: (value: unknown) => boolean };
export const SNAPSHOT_PARTS: Record<SnapshotPart, SnapshotRow> = {
  // The stored compiled keymap with its site rules, as an object, so storage holds it with no escaping. Only the outline is checked here: the shim runs `current_keymap` on it before use.
  keymap: { key: BROWSER_MODULE_SNAPSHOT_KEYMAP_STORAGE_KEY, max_bytes: MAX_SNAPSHOT_BYTES, value_ok: (value) => is_record(value) && typeof value.format_version === "number" && is_record(value.modes) && (value.site_rules === undefined || Array.isArray(value.site_rules)) },
  // The stored config status (CONFIG_STATUS_STORAGE_KEY).
  config: { key: BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, max_bytes: 64 * 1024, value_ok: is_record },
  // The stored theme (THEME_STORAGE_KEY).
  theme: { key: BROWSER_MODULE_SNAPSHOT_THEME_STORAGE_KEY, max_bytes: 16 * 1024, value_ok: (value) => is_record(value) && is_record(value.dark) && is_record(value.light) },
  // The which-key panel of normal mode with no prefix.
  which_key: { key: BROWSER_MODULE_SNAPSHOT_WHICH_KEY_STORAGE_KEY, max_bytes: 128 * 1024, value_ok: (value) => is_record(value) && Array.isArray(value.title) && Array.isArray(value.rows) },
};
export const SNAPSHOT_PART_NAMES = Object.keys(SNAPSHOT_PARTS) as SnapshotPart[];

export const snapshot_cap = (part: SnapshotPart): number => Math.min(SNAPSHOT_PARTS[part].max_bytes, MAX_SNAPSHOT_BYTES);

export function validate_snapshot(part: SnapshotPart, value: unknown): Checked<Snapshot> {
  const row = SNAPSHOT_PARTS[part];
  if (!is_record(value)) return bad("a snapshot must be a table");
  const size = json_bytes(value);
  if (size === undefined) return bad("a snapshot is not plain data");
  if (size > snapshot_cap(part)) return bad(`the ${part} snapshot is too large`);
  if (value.v !== BROWSER_MODULE_PROTOCOL_VERSION) return bad("a snapshot has another protocol version");
  if (value.value === undefined) return { ok: true, value: { v: value.v } };
  // The encoded keymap text. Its row's `value_ok` checks the object once `decode_keymap_value` unpacks it. A plain object is the form an extension before the encoding wrote.
  if (part === "keymap" && typeof value.value === "string") return { ok: true, value: { v: value.v, value: value.value } };
  if (!row.value_ok(value.value)) return bad(`the ${part} snapshot holds the wrong shape`);
  return { ok: true, value: { v: value.v, value: value.value } };
}

// The keymap part holds base64 text of its gzipped JSON, so the cap measures that text. As plain JSON the shipped site rows alone come near the cap, and a user's own rules pass it. Gzip cuts the keymap to about a twentieth.
// The rule is kept apart from the keymap row on purpose: the browser module bundles `SNAPSHOT_PARTS`, and a change to the row changes the module file. The module reads only `v` and forwards the value.
export async function encode_keymap_value(keymap: unknown): Promise<string> {
  const gzipped = new Uint8Array(await new Response(new Blob([JSON.stringify(keymap)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
  let binary = "";
  // In slices: one spread of a long array into a call can overflow the stack.
  for (let start = 0; start < gzipped.length; start += 0x8000) binary += String.fromCharCode(...gzipped.subarray(start, start + 0x8000));
  return btoa(binary);
}

// Rejects on text that is not base64 of gzipped JSON, or that inflates past MAX_KEYMAP_DECODED_BYTES. An object that fails the keymap row's check gives undefined.
// The stream is the page window's own from end to end: a chunk made in the shim's sandbox cannot be written into it, so no hand-fed slices as in `inflate` of zip.ts. Blob and Response join the chunks, so the sandbox needs no new global.
export async function decode_keymap_value(text: string): Promise<unknown> {
  const gzipped = Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  // The trailer's ISIZE (the length mod 2^32, little-endian) stops honest oversized output before any inflating. A trailer that lies meets the count below.
  if (gzipped.length >= 4 && new DataView(gzipped.buffer).getUint32(gzipped.length - 4, true) > MAX_KEYMAP_DECODED_BYTES) throw new RangeError("past its limit");
  const reader = new Blob([gzipped]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  try {
    for (let total = 0; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_KEYMAP_DECODED_BYTES) throw new RangeError("past its limit");
      chunks.push(value as Uint8Array<ArrayBuffer>);
    }
  } catch (error) {
    void best_effort(reader.cancel());
    throw error;
  }
  const keymap: unknown = JSON.parse(await new Response(new Blob(chunks)).text());
  return SNAPSHOT_PARTS.keymap.value_ok(keymap) ? keymap : undefined;
}
