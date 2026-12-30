// The beats of the launch video's main cut, in order: the one list the scenes (demo_take.mjs), the captions and the cuts (demo_trim.mjs) read.
// A name is <clip>_<what>. Lengths are seconds in the finished cut. A beat named *_hold only rests, and is the one kind a cut shortens.
// `end_card` is never filmed: the cut adds it.
const POPUP_CAPTION = "Press ;";
const DRAG_CAPTION = "Drag and drop with the keyboard";
const MOVE_CAPTION = "Move through images/videos, posts and search results";
const MARK_CAPTION = "Mark a few and open them all";
const PAGES_CAPTION = "Works on Firefox's own pages too";
const ADDON_CAPTION = "And inside add-on popups";
const TABS_CAPTION = "Pick tabs, perform actions on them";
const LOOKS_CAPTION = "Make it look like yours";
const VIM_CAPTION = "Vim text editing inside text boxes";
const MACRO_CAPTION = "Including macros and motions";

const SHORT = { short_cut: true };

export const beats = [
  // The fast part: one beat a clip, no captions.
  ["drag_fast", 2.5, null, SHORT],
  ["grid_fast", 1.9, null, SHORT],
  ["results_fast", 2.1, null, SHORT],
  ["settings_fast", 1.9, null, SHORT],
  ["panel_fast", 2.6, null, SHORT],
  ["tabs_fast", 2.1, null, SHORT],
  ["word_fast", 1.9, null, SHORT],
  // The slower part.
  ["looks_plain", 0.4, LOOKS_CAPTION],
  ["looks_status_line", 0.8, LOOKS_CAPTION],
  ["looks_lualine", 1.0, LOOKS_CAPTION],
  ["looks_popup", 0.7, LOOKS_CAPTION],
  ["looks_colorscheme", 0.9, LOOKS_CAPTION],
  ["looks_firefox_theme", 1.2, LOOKS_CAPTION, { needs_theme: true, credit: "Firefox theme: TextFox" }],
  ["board_popup", 1.2, POPUP_CAPTION, SHORT],
  ["board_popup_hold", 0.8, POPUP_CAPTION],
  ["board_group", 0.9, POPUP_CAPTION, SHORT],
  ["board_group_hold", 0.7, POPUP_CAPTION],
  ["board_letters", 0.9, DRAG_CAPTION, SHORT],
  ["board_pick", 0.6, DRAG_CAPTION, SHORT],
  ["board_walk", 1.9, DRAG_CAPTION, SHORT],
  ["board_drop", 0.7, DRAG_CAPTION, SHORT],
  ["board_result_hold", 0.4, DRAG_CAPTION],
  ["items_grid", 3.2, MOVE_CAPTION],
  ["items_list", 1.6, MOVE_CAPTION],
  ["items_mark", 2.0, MARK_CAPTION],
  ["items_open", 1.6, MARK_CAPTION],
  ["pages_addons", 0.4, PAGES_CAPTION],
  ["pages_addons_letters", 1.6, PAGES_CAPTION],
  ["pages_addon_pick", 1.1, PAGES_CAPTION],
  ["pages_settings", 0.4, PAGES_CAPTION],
  ["pages_settings_letters", 1.5, PAGES_CAPTION],
  ["pages_section_pick", 1.2, PAGES_CAPTION],
  ["addon_toolbar", 1.6, ADDON_CAPTION],
  ["addon_open", 1.0, ADDON_CAPTION],
  ["addon_letters", 1.2, ADDON_CAPTION],
  ["addon_switch", 1.5, ADDON_CAPTION],
  ["batch_list", 1.4, TABS_CAPTION],
  ["batch_mark", 2.1, TABS_CAPTION],
  ["batch_close", 1.7, TABS_CAPTION],
  ["vim_to_word", 2.2, VIM_CAPTION],
  ["vim_change_word", 2.5, VIM_CAPTION],
  ["vim_delete_word", 1.2, VIM_CAPTION],
  ["vim_undo", 1.1, VIM_CAPTION, SHORT],
  ["vim_record", 1.1, MACRO_CAPTION, SHORT],
  ["vim_macro", 2.8, MACRO_CAPTION, SHORT],
  ["vim_replay", 1.5, MACRO_CAPTION, SHORT],
  ["end_card", 3.0, "DesertFox: keys and vim commands for all of Firefox", SHORT],
].reduce((rows, [name, seconds, caption, { short_cut = false, needs_theme = false, credit = null } = {}]) => {
  const start_s = rows.at(-1)?.end_s ?? 0;
  const end_s = Math.round((start_s + seconds) * 10) / 10;
  return [...rows, { name, shot: name.split("_")[0], start_s, end_s, caption, short_cut, needs_theme, credit }];
}, []);
