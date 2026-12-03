// The browser module's levels and the minimum level of each feature it says in its hello. Data only. Behavior: docs/design/browser_module.md, "Files".

// One line per level, so two branches that both raise the level conflict here. The hello's `level` counts these lines.
export const MODULE_LEVELS: readonly string[] = [
  "The hello states its level and the parts that do not run. One bad row of the key tree or a DevTools table costs that row only.",
  "The panel of another add-on reports its mode and keys to the status bar and the which-key lists, and the which-key table may grow to 64 KB.",
  "The strip's range table may hold 64 rows, so the extension sends a module of this level the keys of every container.",
  "This is the first level with page code in the toolbar popup of another add-on. Its which-key lists show the keys of the popup's own set.",
  "The which-key panel reads its look from the packaged ui_styles file of the style the state names.",
];
// The computed constants here are marked pure, so a bundle that imports the protocol but reads no level, such as locked_shim.js under its size guard, drops this file.
export const MODULE_LEVEL = /* @__PURE__ */ (() => MODULE_LEVELS.length)();

// Each part of the module (desertfox-<part>.js), with the features it says and the lowest level that has each. The core's MODULE_PARTS lists the same parts.
export const MODULE_FEATURES = {
  "chrome-hints": { page_hints: 1, cmdline_hints: 1, hint_mode_keys: 1, hint_links: 1, hint_filters: 1, hint_states: 1, hint_texts: 1, hint_frames: 1, hint_inspect: 1, hint_media: 1, rapid_toggle: 1, hint_reload: 1, visual_hints: 1 },
  commands: { mode_keys: 1, macro_replay: 1, macro_mode_keys: 1, macro_replay_stop: 1 },
  devtools: { devtools_tools: 1, devtools_cmdline: 1, devtools_search: 1, devtools_hints: 1, devtools_visual: 1 },
  "firefox-pages": { firefox_pages: 1 },
  grab: { hint_grab: 1, hint_grab_move: 1 },
  item: { item_mode: 1, item_keys_2: 1, item_ranges: 1 },
  media: { hint_media_mode: 1, media_which_key: 1, media_info: 1 },
  panes: { pane_moves: 1, pane_focus_down: 1 },
  "popup-walk": { popup_keymap: 1 },
  sidebar: { strip_marks: 1, strip_tab_keys: 1, strip_find: 1, strip_range_rows: 3 },
  statusbar: { bar: 1, bar_message: 1 },
  visual: { visual_mode: 1, caret_keys: 1 },
  whichkey: { which_key_root: 1, which_key_256: 1, which_key_ui_style: 5 },
} as const satisfies Record<string, Record<string, number>>;
export type ModulePart = keyof typeof MODULE_FEATURES;
export type HelloFeature = { [part in ModulePart]: keyof (typeof MODULE_FEATURES)[part] }[ModulePart];

// The level this build needs for every feature: the highest minimum above. The notice, the settings line and the update page name it.
export const NEEDED_MODULE_LEVEL = /* @__PURE__ */ (() => Math.max(...Object.values(MODULE_FEATURES).flatMap((row) => Object.values(row))))();
