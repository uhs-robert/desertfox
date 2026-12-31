// The beats of the launch video's main cut, in order: the one list the scenes (demo_take.mjs), the band (demo_band.mjs) and the cuts (demo_trim.mjs) read.
// A name is <clip>_<what>. Lengths are seconds in the finished cut. A beat named *_hold only rests, and is the one kind a cut shortens.
// Beats with one `phrase` share the keys in the band: a new phrase clears them. Without one, a beat is its own phrase.
// `end_card` is never filmed: the cut adds it.
const WALK_CAPTION = "Move through images, posts and results";
const MARK_CAPTION = "Mark a few, open them all";
const MACRO_CAPTION = "Vim macros in text boxes";
const TABS_CAPTION = "Pick tabs, act on them all";
const PAGES_CAPTION = "Even Firefox's own pages";
const ADDON_CAPTION = "And add-on popups";
const LOOKS_CAPTION = "Make it look like yours";

const SHORT = { short_cut: true };
const DRAG_KEYS = { ...SHORT, phrase: "drag" };

export const beats = [
  // The task: one unbroken scene, with the keys as its only text.
  ["task_open_board", 2.4, null, SHORT],
  ["task_popup", 1.5, null, DRAG_KEYS],
  ["task_pick", 1.5, null, DRAG_KEYS],
  ["task_move", 2.1, null, DRAG_KEYS],
  ["task_edit", 1.5, null, SHORT],
  ["task_word", 3.0, null, SHORT],
  ["task_save", 1.7, null, SHORT],
  ["task_title_hold", 2.5, null, { ...SHORT, title: { name: "DesertFox", subtitle: "Firefox, without the mouse" } }],
  ["items_grid", 3.0, WALK_CAPTION, { ...SHORT, phrase: "grid" }],
  ["items_grid_hold", 0.4, WALK_CAPTION, { phrase: "grid" }],
  ["items_list", 1.7, WALK_CAPTION],
  ["items_mark", 1.9, MARK_CAPTION, SHORT],
  ["items_open", 1.2, MARK_CAPTION, { ...SHORT, phrase: "open" }],
  ["items_open_hold", 0.4, MARK_CAPTION, { phrase: "open" }],
  ["macro_record", 3.6, MACRO_CAPTION, SHORT],
  ["macro_replay", 1.9, MACRO_CAPTION, { ...SHORT, phrase: "replay" }],
  ["macro_result_hold", 1.0, MACRO_CAPTION, { phrase: "replay" }],
  ["tabs_list", 1.4, TABS_CAPTION, { phrase: "tabs" }],
  ["tabs_mark", 1.9, TABS_CAPTION, { phrase: "tabs" }],
  ["tabs_close", 1.7, TABS_CAPTION, { phrase: "tabs" }],
  ["pages_addons", 0.4, PAGES_CAPTION, { phrase: "pages_addons" }],
  ["pages_addons_letters", 1.5, PAGES_CAPTION, { phrase: "pages_addons" }],
  ["pages_addon_pick", 1.1, PAGES_CAPTION, { phrase: "pages_addons" }],
  ["pages_settings", 0.4, PAGES_CAPTION, { phrase: "pages_settings" }],
  ["pages_settings_letters", 1.4, PAGES_CAPTION, { phrase: "pages_settings" }],
  ["pages_section_pick", 1.2, PAGES_CAPTION, { phrase: "pages_settings" }],
  ["addon_toolbar", 1.5, ADDON_CAPTION, { phrase: "addon" }],
  ["addon_open", 1.0, ADDON_CAPTION, { phrase: "addon" }],
  ["addon_letters", 1.2, ADDON_CAPTION, { phrase: "addon" }],
  ["addon_switch", 1.8, ADDON_CAPTION, { phrase: "addon" }],
  ["looks_plain", 0.4, LOOKS_CAPTION],
  ["looks_status_line", 0.8, LOOKS_CAPTION],
  ["looks_lualine", 1.0, LOOKS_CAPTION],
  ["looks_popup", 0.7, LOOKS_CAPTION],
  ["looks_colorscheme", 0.9, LOOKS_CAPTION],
  ["looks_firefox_theme", 1.5, LOOKS_CAPTION, { needs_theme: true, credit: "Firefox theme: TextFox" }],
  ["end_card", 3.0, null, SHORT],
].reduce((rows, [name, seconds, caption, { short_cut = false, needs_theme = false, credit = null, title = null, phrase = name } = {}]) => {
  const start_s = rows.at(-1)?.end_s ?? 0;
  const end_s = Math.round((start_s + seconds) * 10) / 10;
  return [...rows, { name, start_s, end_s, caption, short_cut, needs_theme, credit, title, phrase }];
}, []);

// How many keys of a phrase's row make up each of its commands, in order, so the band can set the commands apart. Typed text is one key, and each letter of a hint label is one.
export const PHRASE_COMMANDS = {
  task_open_board: [1, 1], // f, label
  drag: [3, 1, 1, 1, 1, 1, 1], // ;Gg, label, l four times, Enter
  task_edit: [1, 1], // f, label
  task_word: [1, 3, 1, 1, 1], // Esc, ciw, the new word, Esc twice
  task_save: [1, 1], // f, label
  grid: [1, 1, 1, 1], // l l j h
  items_list: [1, 1], // j j
  items_mark: [1, 1, 1], // v j j
  open: [1], // Ctrl+Enter
  macro_record: [2, 1, 1, 1, 1, 1], // qa, I, the text, Esc, j, q
  replay: [3], // 3@a
  tabs: [1, 1, 1, 1, 1, 1], // T, Tab, Space three times, x
  pages_addons: [3, 1, 2], // ,fa, f, label
  pages_settings: [3, 1, 2], // ,fs, f, label
  addon: [2, 2, 1, 1], // ;C, label, f, label
};

export const END_CARD_TEXT = { name: "DesertFox", promise: "keys and vim commands for all of Firefox", search: "Search for DesertFox on Firefox Add-ons" };
