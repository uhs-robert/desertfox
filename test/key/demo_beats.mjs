// The beats of the launch video's main cut, in order. The scenes in demo_take.mjs report
// each beat to film.json under its name, and the captions and cuts read these rows.
// Times are the storyboard's targets in the finished cut, not times in the take.
// `end_card` is never filmed: the cut adds it.
export const beats = [
  ["opener_still_hold", 0.4, null, false],
  ["opener_board", 0.5, null, true],
  ["opener_popup", 2.1, "Press ; and wait", true],
  ["opener_group", 2.0, "G: grab and move", true],
  ["opener_letters", 1.5, "Letters mark what can drag", true],
  ["opener_pick", 1.0, "Pick a card", true],
  ["opener_walk", 4.9, "Move it key by key", true],
  ["opener_walk_more", 1.6, "Move it key by key", false],
  ["opener_drop", 1.0, "Drop it", true],
  ["opener_result_hold", 2.0, null, false],
  ["grid_start_hold", 2.5, "Item mode starts by itself", false],
  ["grid_walk", 4.0, "h j k l walk the grid", true],
  ["grid_walk_more", 2.5, "h j k l walk the grid", false],
  ["grid_rest_hold", 5.0, null, false],
  ["pages_addons", 2.0, "Firefox's own pages", false],
  ["pages_addons_letters", 2.0, "Hint letters work here too", false],
  ["pages_addon_pick", 2.0, "A letter opens an add-on", false],
  ["pages_settings", 1.0, "Settings too", false],
  ["pages_settings_letters", 1.5, null, false],
  ["pages_section_pick", 1.5, "A letter opens a section", false],
  ["pages_section_hold", 1.0, "A letter opens a section", false],
  ["tabs_list", 1.5, "Tab finder", false],
  ["tabs_rows", 1.5, null, false],
  ["tabs_mark", 4.0, "Mark tabs with Space", false],
  ["tabs_close", 2.0, "Close them together", false],
  ["tabs_strip_hold", 2.0, "Close them together", false],
  ["vim_type", 3.0, "A plain comment box", false],
  ["vim_escape", 2.0, "Vim editing inside the field", true],
  ["vim_change_word", 4.5, "Change a word: ciw", true],
  ["vim_delete_word", 2.5, "dw deletes a word", true],
  ["vim_repeat", 2.0, "Dot repeats it", false],
  ["vim_undo", 2.0, "Undo", false],
  ["end_card", 4.0, "DesertFox: keys for all of Firefox", true],
].reduce((rows, [name, seconds, caption, short_cut]) => {
  const start_s = rows.at(-1)?.end_s ?? 0;
  const end_s = Math.round((start_s + seconds) * 10) / 10;
  return [
    ...rows,
    { name, shot: name.split("_")[0], start_s, end_s, caption, short_cut },
  ];
}, []);
