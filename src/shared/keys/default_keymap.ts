import type { KeymapConfig, ModeBindings } from "../keymap.ts";
import type { BoundInvocation, KeyBinding } from "../invocation.ts";

// The source of docs/keymap.md: `just docs-gen` regenerates its tables from this file.
// Search engine keys (`s`, `S`, `,`) and container keys (`c`) come from the user's config.
// Hint, cmdline, caret and visual commands load their bundle on first use and refuse if it registers no handler.
// The caret and visual motions. `0` and `$` are line ends, `^` the first non-blank, `gg` and `G` the ends of the text, `ge` and `gE` the previous word end.
const MOTIONS: Record<string, { id: string; args: Record<string, unknown>; label?: string; intent?: string }> = {
  h: { id: "caret.move", args: { unit: "char", direction: "back" } },
  l: { id: "caret.move", args: { unit: "char" } },
  j: { id: "caret.move", args: { unit: "line" } },
  k: { id: "caret.move", args: { unit: "line", direction: "back" } },
  "<ArrowLeft>": { id: "caret.move", args: { unit: "char", direction: "back" } },
  "<ArrowRight>": { id: "caret.move", args: { unit: "char" } },
  "<ArrowDown>": { id: "caret.move", args: { unit: "line" } },
  "<ArrowUp>": { id: "caret.move", args: { unit: "line", direction: "back" } },
  w: { id: "caret.move", args: { unit: "word" } },
  b: { id: "caret.move", args: { unit: "word", direction: "back" } },
  e: { id: "caret.move", args: { unit: "word_end" } },
  W: { id: "caret.move", args: { unit: "word", big: true }, label: "Move caret by WORD", intent: "Move the caret to the next WORD, a run of characters between spaces." },
  B: { id: "caret.move", args: { unit: "word", direction: "back", big: true }, label: "Move caret by WORD backward", intent: "Move the caret to the start of the previous WORD, a run of characters between spaces." },
  E: { id: "caret.move", args: { unit: "word_end", big: true }, label: "Move caret to WORD end", intent: "Move the caret to the end of the current WORD, a run of characters between spaces." },
  ge: { id: "caret.move", args: { unit: "word_end", direction: "back" }, label: "Move caret to previous word end", intent: "Move the caret to the end of the previous word." },
  gE: { id: "caret.move", args: { unit: "word_end", direction: "back", big: true }, label: "Move caret to previous WORD end", intent: "Move the caret to the end of the previous WORD, a run of characters between spaces." },
  "0": { id: "caret.move", args: { unit: "line_start" } },
  "^": { id: "caret.move", args: { unit: "line_first" } },
  $: { id: "caret.move", args: { unit: "line_end" } },
  gg: { id: "caret.move", args: { unit: "start" } },
  G: { id: "caret.move", args: { unit: "end" } },
  f: { id: "caret.find", args: {}, label: "Move to a character" },
  t: { id: "caret.find", args: { till: true }, label: "Move before a character" },
  F: { id: "caret.find", args: { direction: "back" }, label: "Move back to a character" },
  T: { id: "caret.find", args: { direction: "back", till: true }, label: "Move back after a character" },
  ";": { id: "caret.move", args: { unit: "find_repeat" }, label: "Repeat the character find" },
  ",": { id: "caret.move", args: { unit: "find_repeat", direction: "back" }, label: "Repeat the character find backward" },
};

// The first keys of vim mode. `0` and `$` are line ends, `^` the first non-blank, `gg` and `G` the ends of the text, `%` the matching bracket, `{` and `}` the empty lines, `*` `#` `n` `N` the word search. A count and `"x` go before any of them.
const VIM_MOVES: ModeBindings = {
  h: { id: "vim.move", args: { unit: "char", direction: "back" } },
  l: { id: "vim.move", args: { unit: "char" } },
  j: { id: "vim.move", args: { unit: "line" } },
  k: { id: "vim.move", args: { unit: "line", direction: "back" } },
  "<ArrowLeft>": { id: "vim.move", args: { unit: "char", direction: "back" } },
  "<ArrowRight>": { id: "vim.move", args: { unit: "char" } },
  "<ArrowDown>": { id: "vim.move", args: { unit: "line" } },
  "<ArrowUp>": { id: "vim.move", args: { unit: "line", direction: "back" } },
  w: { id: "vim.move", args: { unit: "word" } },
  b: { id: "vim.move", args: { unit: "word", direction: "back" } },
  e: { id: "vim.move", args: { unit: "word_end" } },
  W: { id: "vim.move", args: { unit: "word", big: true }, label: "Move by WORD", intent: "Move the cursor to the next WORD, a run of characters between spaces." },
  B: { id: "vim.move", args: { unit: "word", direction: "back", big: true }, label: "Move by WORD backward", intent: "Move the cursor to the start of the previous WORD, a run of characters between spaces." },
  E: { id: "vim.move", args: { unit: "word_end", big: true }, label: "Move to WORD end", intent: "Move the cursor to the end of the current WORD, a run of characters between spaces." },
  ge: { id: "vim.move", args: { unit: "word_end", direction: "back" }, label: "Move to previous word end", intent: "Move the cursor to the end of the previous word." },
  gE: { id: "vim.move", args: { unit: "word_end", direction: "back", big: true }, label: "Move to previous WORD end", intent: "Move the cursor to the end of the previous WORD, a run of characters between spaces." },
  "0": { id: "vim.move", args: { unit: "line_start" } },
  "^": { id: "vim.move", args: { unit: "line_first" } },
  $: { id: "vim.move", args: { unit: "line_end" } },
  gg: { id: "vim.move", args: { unit: "start" } },
  G: { id: "vim.move", args: { unit: "end" } },
  f: { id: "vim.find", args: {}, label: "Move to a character" },
  t: { id: "vim.find", args: { till: true }, label: "Move before a character" },
  F: { id: "vim.find", args: { direction: "back" }, label: "Move back to a character" },
  T: { id: "vim.find", args: { direction: "back", till: true }, label: "Move back after a character" },
  ";": { id: "vim.move", args: { unit: "find_repeat" }, label: "Repeat the character find" },
  ",": { id: "vim.move", args: { unit: "find_repeat", direction: "back" }, label: "Repeat the character find backward" },
  "%": { id: "vim.move", args: { unit: "pair" }, label: "Jump to the matching bracket" },
  "}": { id: "vim.move", args: { unit: "paragraph" }, label: "Move to the next empty line" },
  "{": { id: "vim.move", args: { unit: "paragraph", direction: "back" }, label: "Move to the previous empty line" },
  "*": { id: "vim.search", args: {}, label: "Search for the word" },
  "#": { id: "vim.search", args: { direction: "back" }, label: "Search back for the word" },
  n: { id: "vim.search", args: { last: true }, label: "Repeat the search" },
  N: { id: "vim.search", args: { last: true, direction: "back" }, label: "Repeat the search backward" },
};

const VIM_KEYS: ModeBindings = {
  ...VIM_MOVES,
  i: { id: "vim.enter_insert" },
  a: { id: "vim.enter_insert", args: { where: "after" } },
  I: { id: "vim.enter_insert", args: { where: "line_start" } },
  A: { id: "vim.enter_insert", args: { where: "line_end" } },
  o: { id: "vim.enter_insert", args: { where: "below" } },
  O: { id: "vim.enter_insert", args: { where: "above" } },
  d: { id: "vim.operator", args: { operator: "delete" }, label: "Delete" },
  c: { id: "vim.operator", args: { operator: "change" }, label: "Change" },
  y: { id: "vim.operator", args: { operator: "yank" }, label: "Yank" },
  x: { id: "vim.edit", args: { edit: "delete_char" } },
  X: { id: "vim.edit", args: { edit: "delete_char_back" } },
  D: { id: "vim.edit", args: { edit: "delete_to_end" } },
  C: { id: "vim.edit", args: { edit: "change_to_end" } },
  s: { id: "vim.edit", args: { edit: "change_char" } },
  S: { id: "vim.edit", args: { edit: "change_line" } },
  Y: { id: "vim.edit", args: { edit: "yank_line" } },
  J: { id: "vim.edit", args: { edit: "join" } },
  "~": { id: "vim.edit", args: { edit: "toggle_case" } },
  r: { id: "vim.replace" },
  R: { id: "vim.replace_mode" },
  p: { id: "vim.put" },
  P: { id: "vim.put", args: { where: "before" } },
  v: { id: "vim.visual" },
  V: { id: "vim.visual", args: { kind: "line" } },
  "<C-v>": { id: "vim.visual", args: { kind: "block" } },
  ".": { id: "vim.repeat" },
  u: { id: "vim.undo" },
  "<C-r>": { id: "vim.redo" },
  q: { id: "macro.record" },
  "@": { id: "macro.play" },
};

// The keys both visual modes share.
const VISUAL_KEYS: ModeBindings = {
  ...MOTIONS,
  "<A-?>": { id: "help.whichkey", label: "Show the keys" },
  "/": { id: "find.open", label: "Find forward" },
  "?": { id: "find.open", args: { direction: "backward" }, label: "Find backward" },
  "*": { id: "find.open", args: { source: "word" }, label: "Find word forward" },
  "#": { id: "find.open", args: { source: "word", direction: "backward" }, label: "Find word backward" },
  n: { id: "find.next" },
  N: { id: "find.prev" },
  y: { id: "visual.act", args: { action: "yank" } },
  o: { id: "visual.act", args: { action: "swap" } },
  s: { id: "visual.act", args: { action: "search" } },
  m: { id: "visual.act", args: { action: "menu" }, label: "Open the context menu" },
  ga: { id: "visual.act", args: { action: "ask" }, label: "Ask the chatbot" },
  aw: { id: "visual.object", args: { object: "word" } },
  iw: { id: "visual.object", args: { object: "word", scope: "inner" } },
  as: { id: "visual.object", args: { object: "sentence" } },
  is: { id: "visual.object", args: { object: "sentence", scope: "inner" } },
  p: { id: "visual.open" },
  P: { id: "visual.open", args: { where: "tab" } },
  "<Escape>": { id: "mode.escape" },
  "<C-[>": { id: "mode.escape" },
};

// Hints every list and grid, one list starts at once, and the pick starts item mode on it. The landing walks the picked list.
// j and k walk a site's own list when an option or menu item holds the focus, and scroll otherwise.
const FOCUSED_LIST_ITEM = ":is([role=option],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=listbox],[role=menu]):focus";
const PICK_LIST: KeyBinding = [{ id: "hint.run", args: { filter: "lists" }, label: "Pick a list for item mode" }, { id: "page.item", args: { direction: "current" } }];

// `wm` in normal mode and in the tab range.
const SEND_LABEL = "Move the tabs to a workspace";

const media_action = (action: string, value?: string, label?: string) => ({ id: "media.act", args: { action, ...(value === undefined ? {} : { value }) }, ...(label === undefined ? {} : { label }) });

// The one list of media keys. Media mode binds each key as it stands. The normal `a` group binds each behind `a` (`MEDIA_GROUP`), so `a` and a key does what the key does in the mode. Space is the mode's own: after `a` it holds the group instead. Add a control here and both get it.
const MEDIA_CONTROLS: ModeBindings = {
  F: media_action("fullscreen", undefined, "Toggle fullscreen"),
  h: media_action("seek", "down", "Seek back"),
  l: media_action("seek", "up", "Seek forward"),
  "0": media_action("seek", "reset", "Seek to the start"),
  $: media_action("seek", "end", "Seek to the end"),
  "%": media_action("seek", "percent", "Seek to a percent, as 50%"),
  H: media_action("skip", "previous", "Previous video"),
  L: media_action("skip", "next", "Next video"),
  j: media_action("volume", "down", "Volume down"),
  k: media_action("volume", "up", "Volume up"),
  "<": media_action("speed", "down", "Slow down"),
  ">": media_action("speed", "up", "Speed up"),
  "=": media_action("speed", "reset", "Reset speed"),
  c: media_action("captions", undefined, "Toggle captions"),
  ",": media_action("frame", "down", "Previous frame"),
  ".": media_action("frame", "up", "Next frame"),
  m: media_action("mute", undefined, "Mute or unmute the video"),
  p: media_action("play_pause", undefined, "Play or pause"),
  P: media_action("pip", undefined, "Toggle picture-in-picture"),
  q: { id: "cmdline.open", args: { text: "media quality " }, label: "Pick the quality" },
  r: media_action("loop", undefined, "Toggle loop"),
  i: media_action("info", undefined, "Show the time, speed, quality and volume"),
};
const MEDIA_GROUP: ModeBindings = Object.fromEntries(Object.entries(MEDIA_CONTROLS).map(([key, binding]) => [`a${key}`, binding]));

const BASE_SECTIONS: KeymapConfig = {
  // `s//` and `S//`: search the current site with the built-in `site` engine. Only the shipped keymap may use the letter `/`: the build refuses it in a user file.
  site_keys: { "/": ["site"] },
  // Each key adds its args to a variant of every key in the `;` group that accepts them: `;Bl` opens a link in a background tab, `;xa` deletes every element. The label names the group.
  modifiers: {
    ";r": { rapid: true, label: "Rapid" },
    ";B": { action: "background", label: "Background tab" },
    ";n": { action: "window", label: "New window" },
    ";d": { action: "download", label: "Download" },
    ";o": { action: "inspect", label: "Inspect" },
    ";h": { action: "hover", label: "Hover" },
    ";f": { action: "focus", label: "Focus" },
    ";x": { action: "delete", label: "Delete" },
    ";2": { action: "double_click", label: "Double-click" },
    ";c": { action: "context_menu", label: "Context menu" },
    ";g": { action: "grab", label: "Grab and drop" },
    ";G": { action: "grab_move", label: "Grab and move" },
    ";:": { action: "prompt", label: "Edit in command line" },
  },
  // What which-key calls each group. `s S c C` name the groups that the search and container keys of a user config fill.
  group_names: {
    g: "Go",
    go: "Open quickmark",
    gn: "Open quickmark in new tab",
    gx: "Close tabs",
    d: "Close",
    x: "Stop or close",
    r: "Reload",
    p: "Page",
    "<": "Move Left",
    ">": "Move Right",
    "[": "Previous",
    "]": "Next",
    t: "Tabs",
    tg: "Tab groups",
    tu: "Unload tabs",
    tU: "Load tabs",
    W: "Windows",
    w: "Workspaces",
    e: "Pane",
    E: "Sidebar",
    y: "Copy",
    b: "Bookmark",
    z: "Zoom and scroll",
    ",": "DesertFox",
    ",f": "Firefox pages",
    q: "Record macro",
    "@": "Play macro",
    ";": "Hints",
    ";y": "Yank",
    s: "Search here",
    S: "Search in new tab",
    "s/": "Site search",
    "S/": "Site search in new tab",
    c: "Reopen in container",
    C: "Open in container",
    a: "Media",
  },
  normal: {
    h: { id: "scroll.pixels", args: { dx: -50 }, label: "Scroll left" },
    l: { id: "scroll.pixels", args: { dx: 50 }, label: "Scroll right" },
    j: { id: "page.send_key", args: { key: "ArrowDown", key_code: 40 }, when_present: FOCUSED_LIST_ITEM, label: "Scroll down", fallback: { id: "scroll.lines", args: { count: 10 }, label: "Scroll down" } },
    k: { id: "page.send_key", args: { key: "ArrowUp", key_code: 38 }, when_present: FOCUSED_LIST_ITEM, label: "Scroll up", fallback: { id: "scroll.lines", args: { count: -10 }, label: "Scroll up" } },
    gg: { id: "page.send_key", args: { key: "Home", key_code: 36 }, when_present: FOCUSED_LIST_ITEM, label: "First item, or scroll to top", fallback: { id: "scroll.to", args: { percent: 0 }, label: "First item, or scroll to top" } },
    G: { id: "page.send_key", args: { key: "End", key_code: 35 }, when_present: FOCUSED_LIST_ITEM, label: "Last item, or scroll to bottom", fallback: { id: "scroll.to", args: { percent: 100 }, label: "Last item, or scroll to bottom" } },
    $: { id: "scroll.to", args: { percent: 100, axis: "x" }, label: "Scroll to right edge" },
    "0": { id: "scroll.to", args: { percent: 0, axis: "x" }, label: "Scroll to left edge" },
    "^": { id: "scroll.to", args: { percent: 0, axis: "x" }, label: "Scroll to left edge" },
    "<C-d>": { id: "scroll.pages", args: { fraction: 0.5 }, label: "Scroll half page down" },
    "<C-u>": { id: "scroll.pages", args: { fraction: -0.5 }, label: "Scroll half page up" },
    "<C-f>": { id: "find.open", label: "Find forward" },
    "<C-g>": { id: "find.next", label: "Next match" },
    "<CS-g>": { id: "find.prev", label: "Previous match" },

    H: { id: "page.back" },
    L: { id: "page.forward" },
    "<C-o>": { id: "page.jump", args: { direction: "older" }, label: "Jump back" },
    "<C-i>": { id: "page.jump", args: { direction: "newer" }, label: "Jump forward" },
    rr: { id: "page.reload" },
    rh: { id: "page.reload", args: { hard: true }, label: "Hard reload" },
    R: { id: "page.reload", args: { hard: true }, label: "Hard reload" },
    rc: { id: "page.reload", args: { clear: "site" }, label: "Clear site data, reload" },
    // The command line opens with the flag typed, and Enter confirms: this one logs you out of every site.
    rC: { id: "page.reload", args: { clear: "all" }, prompt: { param: "clear" }, label: "Clear all data, reload" },
    xp: { id: "page.stop" },
    gr: { id: "page.reader" },
    gh: { id: "page.home" },
    gH: { id: "page.home", args: { where: "tab" } },
    "]]": { id: "page.follow", args: { direction: "next" }, label: "Next page" },
    "[[": { id: "page.follow", args: { direction: "prev" }, label: "Previous page" },
    "]i": { id: "page.focus_field", args: { direction: "next" }, label: "Next form control" },
    "[i": { id: "page.focus_field", args: { direction: "prev" }, label: "Previous form control" },
    "]h": { id: "page.heading", args: { direction: "next" }, label: "Next heading" },
    "[h": { id: "page.heading", args: { direction: "prev" }, label: "Previous heading" },
    "}": { id: "page.heading", args: { direction: "next_block" }, label: "Next paragraph" },
    "{": { id: "page.heading", args: { direction: "prev_block" }, label: "Previous paragraph" },
    "]H": { id: "page.heading", args: { direction: "last" }, label: "Last heading" },
    "[H": { id: "page.heading", args: { direction: "first" }, label: "First heading" },
    "]'": { id: "mark.step", args: { direction: "next" }, label: "Next mark" },
    "['": { id: "mark.step", args: { direction: "prev" }, label: "Previous mark" },
    "]l": { id: "page.focus_link", args: { direction: "next" }, label: "Next link" },
    "[l": { id: "page.focus_link", args: { direction: "prev" }, label: "Previous link" },
    "]g": { id: "tabgroup.next" },
    "[g": { id: "tabgroup.prev" },
    "]t": { id: "tab.next" },
    "[t": { id: "tab.prev" },
    "]T": { id: "tab.goto", args: { index: -1 }, label: "Last tab" },
    "[T": { id: "tab.goto", args: { index: 1 }, label: "First tab" },
    "]j": { id: "page.jump", args: { direction: "newer" }, label: "Jump forward" },
    "[j": { id: "page.jump", args: { direction: "older" }, label: "Jump back" },
    "]v": { id: "media.act", args: { action: "skip", value: "next" }, label: "Next video" },
    "[v": { id: "media.act", args: { action: "skip", value: "previous" }, label: "Previous video" },
    sh: { id: "cmdline.open", args: { text: "heading " }, label: "Search headings" },

    ".": { id: "command.repeat" },

    J: { id: "tab.next" },
    K: { id: "tab.prev" },
    gt: { id: "tab.goto", label: "Next tab" },
    gT: { id: "tab.prev" },
    ga: { id: "tab.goto_audible" },
    gl: { id: "tab.alternate" },
    gL: { id: "tab.alternate_any_window" },
    gp: { id: "tab.split_other" },
    gP: { id: "tab.split_swap" },
    ep: { id: "tab.split_other" },
    es: { id: "tab.split_swap" },
    en: { id: "pane.split", args: { with: "new" } },
    eN: { id: "pane.split", args: { with: "next" } },
    eu: { id: "pane.unsplit" },
    ex: { id: "pane.close_both" },
    eo: { id: "pane.close_other" },
    "e<": { id: "pane.resize", args: { direction: "narrow" }, label: "Shrink pane" },
    "e>": { id: "pane.resize", args: { direction: "widen" }, label: "Grow pane" },
    "e-": { id: "pane.resize", args: { direction: "shorter" }, label: "Shrink pane height" },
    "e+": { id: "pane.resize", args: { direction: "taller" }, label: "Grow pane height" },
    "e=": { id: "pane.equalize" },
    eh: { id: "pane.focus_side", args: { direction: "left" }, label: "Focus left" },
    el: { id: "pane.focus_side", args: { direction: "right" }, label: "Focus right" },
    ej: { id: "pane.focus_side", args: { direction: "down" }, label: "Focus down" },
    ek: { id: "pane.focus_side", args: { direction: "up" }, label: "Focus up" },
    ee: { id: "pane.focus", args: { region: "sidebar" }, label: "Focus sidebar" },
    eD: { id: "pane.focus", args: { region: "devtools" }, label: "Focus DevTools" },
    eH: { id: "pane.move", args: { direction: "left" }, label: "Move left" },
    eL: { id: "pane.move", args: { direction: "right" }, label: "Move right" },
    eJ: { id: "pane.move", args: { direction: "down" }, label: "Dock DevTools at the bottom" },
    // The E group works on the sidebar's panels.
    Eb: { id: "sidebar_panel.toggle", args: { panel: "bookmarks" }, label: "Bookmarks" },
    Eh: { id: "sidebar_panel.toggle", args: { panel: "history" }, label: "History" },
    Es: { id: "sidebar_panel.toggle", args: { panel: "synced_tabs" }, label: "Synced tabs" },
    Eo: { id: "sidebar_panel.toggle", args: { panel: "open_tabs" }, label: "Open tabs" },
    Ea: { id: "sidebar_panel.toggle", args: { panel: "ai_chat" }, label: "AI chat" },
    Ee: { id: "pane.focus", args: { region: "sidebar" }, label: "Focus sidebar" },
    EE: { id: "sidebar_panel.toggle", prompt: { param: "panel" }, label: "Add-on panel, pick from a list" },
    Ex: { id: "sidebar_panel.close", label: "Close the panel" },
    gF: { id: "frame.exit" },
    g0: { id: "tab.goto", args: { index: 1 }, label: "First tab" },
    g$: { id: "tab.goto", args: { index: -1 }, label: "Last tab" },
    T: { id: "tab.switch", prompt: { param: "tab" } },
    "<<": { id: "tab.move", args: { offset: -1 }, label: "Move tab left" },
    ">>": { id: "tab.move", args: { offset: 1 }, label: "Move tab right" },
    xx: { id: "tab.close" },
    dd: { id: "tab.close" },
    D: { id: "tab.close", args: { side: "focus_previous" } },
    dL: { id: "tab.close", args: { side: "all_after" }, label: "Close tabs after this one" },
    dH: { id: "tab.close", args: { side: "all_before" }, label: "Close tabs before this one" },
    do: { id: "tab.close", args: { side: "others" }, label: "Close all other tabs" },
    gx0: { id: "tab.close", args: { side: "all_before" }, label: "Close tabs before this one" },
    gx$: { id: "tab.close", args: { side: "all_after" }, label: "Close tabs after this one" },
    u: { id: "tab.undo_close" },
    "<C-r>": { id: "tab.redo_close" },
    "<A-m>": { id: "tab.mute" },

    // The a group is the media mode's keys behind `a` (`MEDIA_CONTROLS`). `aa` starts the mode, and `A` types the rest of a media command.
    ...MEDIA_GROUP,
    aa: { id: "media.act", args: { action: "enter" }, label: "Start media mode" },
    A: { id: "cmdline.open", args: { text: "media " }, label: "Media command" },

    // The t group works on tabs. Plain `t` is only a prefix.
    tt: { id: "open.url", args: { where: "tab" }, prompt: { param: "url" } },
    tT: { id: "tab.switch", prompt: { param: "tab" } },
    ts: { id: "session.save", prompt: { param: "name" } },
    tS: { id: "session.open", prompt: { param: "name" } },
    td: { id: "tab.duplicate" },
    tm: { id: "tab.move", prompt: { param: "tab" } },
    tM: { id: "cmdline.open", args: { text: "tab.move --offset=" }, label: "Move tab by an offset" },
    tp: { id: "tab.pin" },
    ta: { id: "tab.goto_audible" },
    t0: { id: "tab.goto", args: { index: 1 }, label: "First tab" },
    "t$": { id: "tab.goto", args: { index: -1 }, label: "Last tab" },
    tl: { id: "tab.alternate" },
    tL: { id: "tab.alternate_any_window" },
    tuu: { id: "tab.unload" },
    tuh: { id: "tab.unload", args: { side: "all_before" }, label: "Unload tabs before this one" },
    tul: { id: "tab.unload", args: { side: "all_after" }, label: "Unload tabs after this one" },
    tUh: { id: "tab.load", args: { side: "all_before" }, label: "Load tabs before this one" },
    tUl: { id: "tab.load", args: { side: "all_after" }, label: "Load tabs after this one" },

    // The tg group works on the tab's native tab group.
    tga: { id: "tabgroup.add", prompt: { param: "group" }, label: "Add tab to a group" },
    tgA: { id: "tabgroup.add", label: "Add tab to a new group" },
    tgd: { id: "tabgroup.remove" },
    tgD: { id: "tabgroup.close" },
    tgo: { id: "tabgroup.close_others" },
    tgn: { id: "tabgroup.name", prompt: { param: "title" } },
    tgc: { id: "tabgroup.collapse" },
    tge: { id: "tabgroup.expand" },
    tgt: { id: "tabgroup.toggle" },
    tgl: { id: "tabgroup.color", prompt: { param: "color" } },
    tgw: { id: "tabgroup.workspace", prompt: { param: "workspace" } },
    tgj: { id: "tabgroup.next" },
    tgk: { id: "tabgroup.prev" },

    // The W group works on windows.
    Ww: { id: "window.new", prompt: { param: "url", prefill: { from: "current_url" } }, label: "New window, edit current URL" },
    WW: { id: "window.new", prompt: { param: "url" }, label: "New window, enter URL" },
    Wo: { id: "window.close_others" },
    Wn: { id: "window.new" },
    Wp: { id: "window.new", args: { private: true }, label: "New private window" },
    Wc: { id: "window.close" },
    Wa: { id: "tab.attach", prompt: { param: "window" } },
    WD: { id: "tab.detach" },
    Wh: { id: "hint.run", args: { action: "window" }, label: "Click element in new window" },
    Wu: { id: "window.undo_close" },
    // The w group works on workspaces.
    ww: { id: "workspace.open", prompt: { param: "name" } },
    w1: { id: "workspace.slot", args: { slot: 1 }, label: "Workspace 1" },
    w2: { id: "workspace.slot", args: { slot: 2 }, label: "Workspace 2" },
    w3: { id: "workspace.slot", args: { slot: 3 }, label: "Workspace 3" },
    w4: { id: "workspace.slot", args: { slot: 4 }, label: "Workspace 4" },
    w5: { id: "workspace.slot", args: { slot: 5 }, label: "Workspace 5" },
    w6: { id: "workspace.slot", args: { slot: 6 }, label: "Workspace 6" },
    w7: { id: "workspace.slot", args: { slot: 7 }, label: "Workspace 7" },
    w8: { id: "workspace.slot", args: { slot: 8 }, label: "Workspace 8" },
    w9: { id: "workspace.slot", args: { slot: 9 }, label: "Workspace 9" },
    wn: { id: "workspace.new", prompt: { param: "name" } },
    wr: { id: "workspace.rename", prompt: { param: "name" } },
    wx: { id: "workspace.close" },
    wo: { id: "workspace.close_others" },
    wm: { id: "tab.act", args: { action: "workspace" }, prompt: { param: "workspace" }, label: SEND_LABEL },
    "w<": { id: "workspace.shift", args: { direction: "earlier" }, label: "Move workspace earlier" },
    "w>": { id: "workspace.shift", args: { direction: "later" }, label: "Move workspace later" },
    ws: { id: "workspace.number", prompt: { param: "number" }, label: "Give the workspace a number" },
    wl: { id: "workspace.last", label: "Switch to the previous workspace" },
    U: { id: "window.undo_close" },

    yy: { id: "copy.url", args: { format: "plain" } },
    yc: { id: "copy.url", args: { format: "canonical" } },
    ym: { id: "copy.url", args: { format: "markdown" } },
    yo: { id: "copy.url", args: { format: "org" } },
    ys: { id: "copy.url", args: { format: "short" } },
    yt: { id: "copy.url", args: { format: "title" } },
    yL: { id: "copy.links", args: { scope: "page", format: "markdown" }, label: "Copy page links" },
    yl: { id: "copy.links", args: { scope: "viewport", format: "markdown" }, label: "Copy links in view" },
    yT: { id: "copy.tabs", args: { scope: "window", format: "markdown" }, label: "Copy tab links" },
    gu: { id: "url.parent" },
    gU: { id: "url.root" },
    "<C-a>": { id: "url.increment", args: { direction: "up" } },
    "<C-x>": { id: "url.increment", args: { direction: "down" } },
    "]c": { id: "url.increment", args: { direction: "up" } },
    "[c": { id: "url.increment", args: { direction: "down" } },
    gi: { id: "page.focus_input" },
    I: PICK_LIST,
    i: { id: "mode.insert" },

    pp: { id: "open.clipboard", args: { where: "here" } },
    pt: { id: "open.clipboard", args: { where: "tab" } },
    pw: { id: "open.clipboard", args: { where: "window" } },
    pT: { id: "open.tabs_list", label: "Open tabs from a list" },
    P: { id: "open.clipboard", args: { where: "tab" } },
    pr: { id: "page.print" },
    ps: { id: "page.save_pdf" },
    pc: { id: "page.screenshot" },
    pC: { id: "page.screenshot", args: { scope: "page" }, label: "Screenshot full page" },
    ba: { id: "bookmark.add", prompt: { param: "url", prefill: { from: "current_url" } }, label: "Add bookmark, edit URL" },
    bA: { id: "bookmark.add", prompt: { param: "folder" }, label: "Add bookmark, pick folder" },
    be: { id: "bookmark.edit_url", prompt: { param: "url", prefill: { from: "current_url" } }, label: "Edit bookmark address" },
    br: { id: "bookmark.rename", prompt: { param: "title", prefill: { from: "bookmark_title" } }, label: "Rename bookmark" },
    bm: { id: "bookmark.move", prompt: { param: "folder" }, label: "Move bookmark to folder" },
    bf: { id: "bookmark.open_folder", args: { where: "tab" }, prompt: { param: "folder" }, label: "Open folder in tabs" },
    bF: { id: "bookmark.open_folder", args: { where: "window" }, prompt: { param: "folder" }, label: "Open folder in a new window" },
    bd: { id: "bookmark.remove" },
    bD: { id: "bookmark.remove", prompt: { param: "bookmark" }, label: "Remove bookmark, pick from list" },
    bb: { id: "bookmark.open", args: { where: "here" }, prompt: { param: "bookmark" } },
    B: { id: "bookmark.open", args: { where: "tab" }, prompt: { param: "bookmark" } },

    zi: { id: "zoom.by", args: { delta: 0.1 }, label: "Zoom in" },
    "z+": { id: "zoom.by", args: { delta: 0.1 }, label: "Zoom in" },
    zo: { id: "zoom.by", args: { delta: -0.1 }, label: "Zoom out" },
    "z-": { id: "zoom.by", args: { delta: -0.1 }, label: "Zoom out" },
    zm: { id: "zoom.by", args: { delta: 0.5 }, label: "Zoom in a lot" },
    zM: { id: "zoom.by", args: { delta: 0.5 }, label: "Zoom in a lot" },
    zr: { id: "zoom.by", args: { delta: -0.5 }, label: "Zoom out a lot" },
    zR: { id: "zoom.by", args: { delta: -0.5 }, label: "Zoom out a lot" },
    "z=": { id: "zoom.set", args: { level: 1 }, label: "Reset zoom" },
    zI: { id: "zoom.set", args: { level: 3 }, label: "Zoom to 300%" },
    zO: { id: "zoom.set", args: { level: 0.3 }, label: "Zoom to 30%" },
    zt: { id: "scroll.align", args: { position: "top" } },
    zz: { id: "scroll.align", args: { position: "center" } },
    zb: { id: "scroll.align", args: { position: "bottom" } },

    "<S-Escape>": { id: "mode.set", args: { mode: "ignore" } },
    "<Escape>": { id: "mode.escape" },
    "<C-[>": { id: "mode.escape" },
    "<C-v>": { id: "mode.pass_next" },
    "<F1>": { id: "help.open" },

    // `,` is the built-in leader for DesertFox's own commands. Space stays with the page. A lone `,` no longer reaches pages; `pass = ","` gives it back to one site.
    ",r": { id: "config.reload" },
    ",h": { id: "help.open" },
    ",s": { id: "help.open", args: { name: "settings" }, label: "Settings page" },
    ",t": { id: "settings.toggle", prompt: { param: "name" } },
    ",,": { id: "open.anything", prompt: { param: "query" }, label: "Find anything" },
    ",b": { id: "page.blur" },
    ",e": { id: "pane.focus", args: { region: "sidebar" }, label: "Focus the sidebar" },
    ",?": { id: "help.whichkey" },
    "<A-?>": { id: "help.whichkey", label: "Show the keys" },
    ",\"": { id: "register.list", prompt: { param: "name" }, label: "List registers" },
    // The ,f group opens Firefox's own pages. ,ff also reaches the pages that have no key of their own.
    ",fs": { id: "browser.open_firefox_page", args: { page: "settings" }, label: "Firefox settings" },
    ",fa": { id: "browser.open_firefox_page", args: { page: "addons" }, label: "Firefox add-ons" },
    ",fd": { id: "browser.open_firefox_page", args: { page: "downloads" }, label: "Firefox downloads" },
    ",fc": { id: "browser.open_firefox_page", args: { page: "config" }, label: "Firefox about:config" },
    ",fp": { id: "browser.open_firefox_page", args: { page: "profiles" }, label: "Firefox profiles" },
    ",fS": { id: "browser.open_firefox_page", args: { page: "support" }, label: "Firefox support info" },
    ",fD": { id: "browser.open_firefox_page", args: { page: "debugging" }, label: "Firefox debugging" },
    ",fl": { id: "browser.open_firefox_page", args: { page: "logins" }, label: "Firefox passwords" },
    ",fP": { id: "browser.open_firefox_page", args: { page: "processes" }, label: "Firefox processes" },
    ",ff": { id: "browser.open_firefox_page", prompt: { param: "page" }, label: "Firefox page" },

    m: { id: "mark.add" },
    q: { id: "macro.record" },
    "@": { id: "macro.play" },
    "'": { id: "mark.jump" },
    "`": { id: "mark.jump" },

    o: { id: "open.url", args: { where: "here" }, prompt: { param: "url" } },
    O: { id: "open.url", args: { where: "tab" }, prompt: { param: "url" } },
    ge: { id: "open.url", args: { where: "here" }, prompt: { param: "url", prefill: { from: "current_url" } } },
    gE: { id: "open.url", args: { where: "tab" }, prompt: { param: "url", prefill: { from: "current_url" } } },
    M: { id: "quickmark.add" },
    go: { id: "quickmark.open", args: { where: "here" } },
    gn: { id: "quickmark.open", args: { where: "tab" } },
    f: { id: "hint.run", args: { action: "here" }, label: "Click element" },
    F: { id: "hint.run", args: { action: "background" }, label: "Click element in background tab" },
    v: { id: "mode.set", args: { mode: "caret", keep: "selection" }, label: "Start caret mode" },
    V: { id: "mode.set", args: { mode: "visual" }, label: "Start visual mode" },
    ";v": { id: "hint.run", args: { action: "caret", filter: "prose" }, label: "Start caret mode at text" },
    ";V": { id: "hint.run", args: { action: "visual", filter: "prose" }, label: "Start visual mode at text" },
    ";u": { id: "cmdline.open", args: { text: "hint --custom " }, label: "Hint a CSS selector" },
    ";;": { id: "cmdline.open", args: { text: "hint " }, label: "Open the command line with hint" },
    ";b": { id: "hint.run", args: { filter: "buttons" }, label: "Click button", variant_label: "Button" },
    ";a": { id: "hint.run", args: { filter: "every" }, label: "Click every element", variant_label: "Every element" },
    ";t": { id: "hint.run", args: { filter: "prose" }, label: "Click text", variant_label: "Text" },
    ";s": { id: "hint.run", args: { action: "grab_swipe", filter: "swipeable" }, label: "Swipe a carousel or slider with the keys" },
    ";S": { id: "hint.run", args: { action: "screenshot", filter: "blocks" }, label: "Screenshot an element" },
    ";i": { id: "hint.run", args: { filter: "inputs" }, label: "Click input", variant_label: "Input" },
    ";l": { id: "hint.run", args: { filter: "links" }, label: "Click link", variant_label: "Link" },
    ";I": { id: "hint.run", args: { filter: "images" }, label: "Open image in new tab", variant_label: "Image" },
    ";yl": { id: "hint.run", args: { action: "copy", filter: "links" }, label: "Copy link URL" },
    ";yi": { id: "hint.run", args: { action: "copy_image", filter: "images" }, label: "Copy picture" },
    ";yI": { id: "hint.run", args: { action: "copy", filter: "images" }, label: "Copy image URL" },
    ";ym": { id: "hint.run", args: { action: "copy", filter: "media" }, label: "Copy media URL" },
    ";yf": { id: "hint.run", args: { action: "copy", filter: "frames" }, label: "Copy frame URL" },
    ";yt": { id: "hint.run", args: { action: "copy_text", filter: "all" }, label: "Copy text" },
    ";yc": { id: "hint.run", args: { action: "copy_selector", filter: "every" }, label: "Copy CSS selector" },
    ";Y": { id: "hint.run", args: { action: "copy", filter: "links", rapid: true }, label: "Copy several link URLs" },
    ";yh": { id: "hint.run", args: { action: "copy_html", filter: "every" }, label: "Copy outer HTML" },
    // `;f` is a modifier, so the focus variants of the filter keys derive from it. These keys are hand-bound: the frames filter has no key of its own to derive from.
    ";ff": { id: "hint.run", args: { filter: "frames" }, label: "Focus frame" },
    // The frame variants of three modifiers stay as hand-bound keys, because the frames filter has no source key.
    ";of": { id: "hint.run", args: { action: "inspect", filter: "frames" }, label: "Inspect frame" },
    ";hf": { id: "hint.run", args: { action: "hover", filter: "frames" }, label: "Hover frame" },
    ";xf": { id: "hint.run", args: { action: "delete", filter: "frames" }, label: "Delete frame" },
    ";fF": { id: "frame.exit" },
    ";fs": { id: "hint.run", args: { action: "focus", filter: "scrollable" }, label: "Focus scroll box" },
    ";fe": { id: "page.focus_input", label: "Main input" },
    ";fh": { id: "hint.run", args: { action: "focus", filter: "headings" }, label: "Focus heading" },
    ";C": { id: "hint.browser" },
    ";m": { id: "hint.run", args: { filter: "media" }, label: "Play or pause media", variant_label: "Media" },
    ";M": { id: "hint.run", args: { action: "enter_media", filter: "media" }, label: "Start media mode at a video" },
    // `;g` and `;G` are modifiers, so these two keys are the draggable group under them: the filter letter `g` follows the modifier `g`.
    ";gg": { id: "hint.run", args: { action: "grab", filter: "draggable" }, label: "Grab an element and drop it on a target", variant_label: "Draggable" },
    ";Gg": { id: "hint.run", args: { action: "grab_move", filter: "draggable" }, label: "Grab an element and move it with the keys", variant_label: "Draggable" },
    ":": { id: "cmdline.open" },
    "/": { id: "find.open", label: "Find forward" },
    "?": { id: "find.open", args: { direction: "backward" }, label: "Find backward" },
    "*": { id: "find.open", args: { source: "word" }, label: "Find word forward" },
    "#": { id: "find.open", args: { source: "word", direction: "backward" }, label: "Find word backward" },
    n: { id: "find.next" },
    N: { id: "find.prev" },
    "g?": { id: "help.open" },
    gV: { id: "mode.set", args: { mode: "caret", keep: "selection" }, label: "Start caret mode" },
  },
  hint: {
    "<A-?>": { id: "help.whichkey", label: "Show the keys" },
    "<Escape>": { id: "mode.escape" },
    "<C-[>": { id: "mode.escape" },
    "/": { id: "hint.key", args: { key: "slash" }, label: "Type link text" },
    "<Tab>": { id: "hint.key", args: { key: "tab" }, label: "Next match, or turn overlapping labels (every element in a grab drop)" },
    "<S-Tab>": { id: "hint.key", args: { key: "shift_tab" }, label: "Previous match, or turn overlapping labels back" },
    "<Enter>": { id: "hint.key", args: { key: "enter" }, label: "Pick the active match" },
    "<Space>": { id: "hint.key", args: { key: "space" }, label: "Rapid on or off (in label mode)" },
    r: { id: "hint.key", args: { key: "reload" }, label: "Read the page again (in label mode)" },
  },
  cmdline: {
    "<Escape>": { id: "mode.escape" },
    "<C-c>": { id: "cmdline.close", label: "Close the line (copies when text is selected)" },
    "<Tab>": { id: "cmdline.next_completion", args: { into_list: true }, label: "Next row, and on tab rows start list mode" },
    "<A-ArrowDown>": { id: "cmdline.next_completion" },
    "<S-Tab>": { id: "cmdline.prev_completion", args: { into_list: true }, label: "Previous row, and on tab rows start list mode" },
    "<A-ArrowUp>": { id: "cmdline.prev_completion" },
    "<Enter>": { id: "cmdline.submit" },
    "<S-Enter>": { id: "cmdline.submit", args: { where: "tab" }, label: "Run and open in a new tab" },
    "<ArrowUp>": { id: "cmdline.history", args: { direction: "prev" } },
    "<ArrowDown>": { id: "cmdline.history", args: { direction: "next" } },
    "<C-u>": { id: "cmdline.clear" },
    "<C-h>": { id: "cmdline.help" },
    "<A-n>": { id: "vim.enter", label: "Vim mode" },
  },
  caret: {
    "<A-?>": { id: "help.whichkey", label: "Show the keys" },
    v: { id: "mode.set", args: { mode: "visual" } },
    V: { id: "mode.set", args: { mode: "visual_line" }, label: "Start line visual mode" },
    "<Escape>": { id: "mode.escape" },
    "<C-[>": { id: "mode.escape" },
    "/": { id: "find.open", label: "Find forward" },
    "?": { id: "find.open", args: { direction: "backward" }, label: "Find backward" },
    "*": { id: "find.open", args: { source: "word" }, label: "Find word forward" },
    "#": { id: "find.open", args: { source: "word", direction: "backward" }, label: "Find word backward" },
    n: { id: "find.next" },
    N: { id: "find.prev" },
    ...MOTIONS,
  },
  visual: {
    ...VISUAL_KEYS,
    V: { id: "mode.set", args: { mode: "visual_line" }, label: "Switch to line visual mode" },
  },
  visual_line: {
    ...VISUAL_KEYS,
    v: { id: "mode.set", args: { mode: "visual" }, label: "Switch to character visual mode" },
    V: { id: "mode.set", args: { mode: "caret" }, label: "Return to caret mode" },
  },
  insert: {
    "<A-?>": { id: "help.whichkey", label: "Show the keys" },
    "<Escape>": { id: "mode.escape" },
    "<C-r>": { id: "register.paste", label: "Paste register" },
    "<C-o>": { id: "text.edit_external", label: "Edit the field in the external editor" },
    "<A-Escape>": { id: "page.send_key", args: { key: "Escape", key_code: 27 }, label: "Send Escape to the page" },
    "<A-n>": { id: "vim.enter", label: "Vim mode" },
  },
  // Normal mode inside a text box: the first key of each command. The keys after an operator, a text object and the digits after it go to the vim bundle's sink. Every other key does nothing: key_flow.ts cancels it, so none types.
  vim: {
    ...VIM_KEYS,
    "<Escape>": { id: "mode.escape" },
    "<C-[>": { id: "mode.escape" },
    "<C-o>": { id: "text.edit_external", label: "Edit the field in the external editor" },
    "<A-Escape>": { id: "page.send_key", args: { key: "Escape", key_code: 27 }, label: "Send Escape to the page" },
    "<A-?>": { id: "help.whichkey", label: "Show the keys" },
  },
  ignore: {
    "<S-Escape>": { id: "mode.set", args: { mode: "normal" } },
  },
  browser: {
    "<A-j>": { id: "tab.next" },
    "<A-k>": { id: "tab.prev" },
    "<A-,>": { id: "browser.focus_page" },
    "<A-o>": { id: "mode.normal_once", label: "One normal command" },
  },
  // The browser module takes these ahead of every other key. With no module, or one that does not take them, the `browser` chords above run.
  window: {
    "<A-h>": { id: "pane.focus_side", args: { direction: "left" }, label: "Focus left" },
    "<A-j>": { id: "pane.focus_side", args: { direction: "down" }, label: "Focus down" },
    "<A-k>": { id: "pane.focus_side", args: { direction: "up" }, label: "Focus up" },
    "<A-l>": { id: "pane.focus_side", args: { direction: "right" }, label: "Focus right" },
  },
};

// The keys of the media mode. Of normal mode it takes only `MEDIA_KEYS_OF_NORMAL`, whose commands run in media mode, so a hint or `:media quality` never leaves it. Everything else of normal mode stays out of reach, a key the user binds there included. A taken key can make a free letter a prefix (`;` for `;M`), and then that letter no longer reaches the page. A digit is a count (`5l`), except `0`, which is the start unless a count is under way.
const MEDIA_KEYS: ModeBindings = {
  "<Escape>": { id: "mode.escape" },
  "<C-[>": { id: "mode.escape" },
  "?": { id: "help.whichkey", label: "Show the keys" },
  "<A-?>": { id: "help.whichkey", label: "Show the keys" },
  ...MEDIA_CONTROLS,
  "<Space>": media_action("play_pause", undefined, "Play or pause"),
};

// The keys of item mode, which walks the list or grid of items that the finder reads (`src/content/item/finder.ts`). A site row binds the same keys with its own item selector in its `item` keymap. With no list on the page, j, k, h, l, gg and G scroll as the plain keys do. It takes the normal keys whose commands run in item mode (`MODE_PARENTS`), and any other key goes to the page. A taken key can make a free letter a prefix (`t` for `t0`), and then that letter no longer reaches the page. Media mode started here returns to item mode on Escape. The hints label the whole page, with the current item's targets first. `I` picks another list. `zt`, `zz` and `zb` go back to the current item and then scroll it to the top, middle or bottom.
// The `hover` arg is the `item_hover` setting: compile drops it when the setting is off.
const item_step = (direction: "down" | "up" | "left" | "right" | "first" | "last" | "next_section" | "prev_section", label: string) => ({ id: "page.item", args: { direction, hover: true }, label });
const item_align = (position: "top" | "center" | "bottom", label: string) => [{ id: "page.item", args: { direction: "current" }, label }, { id: "scroll.align", args: { position } }];
// `body` focus never matches, unlike `when_focus`, so a page that shows a tree keeps the plain item keys until the focus is in the tree. A tree that moves its focus by aria-activedescendant holds the focus itself and so matches.
const TREE_HAS_FOCUS = "[role=tree]:focus-within";
// A key of item mode that walks a tree while the focus is in a treeitem, and runs `fallback` otherwise (a page with no tree, or a focus outside one).
const aria_tree = (action: "parent" | "left" | "child" | "next" | "prev" | "fold" | "unfold" | "toggle", label: string, fallback?: BoundInvocation): BoundInvocation => ({ id: "page.tree", args: { action, preset: "aria" }, label, when_present: TREE_HAS_FOCUS, ...(fallback && { fallback }) });
const ENTER_ITEM_VISUAL = [{ id: "mode.set", args: { mode: "item_visual" }, label: "Select a range of items" }, { id: "page.item", args: { direction: "current", extend: true } }];
const ITEM_KEYS: ModeBindings = {
  // These serve normal mode, though their commands run in item mode too.
  ";fF": null,
  ";fe": null,
  gF: null,
  "<Escape>": { id: "mode.escape" },
  "<C-[>": { id: "mode.escape" },
  "?": { id: "help.whichkey", label: "Show the keys" },
  "<A-?>": { id: "help.whichkey", label: "Show the keys" },
  I: PICK_LIST,
  zt: item_align("top", "Back to the current item, at the top"),
  zz: item_align("center", "Back to the current item, in the middle"),
  zb: item_align("bottom", "Back to the current item, at the bottom"),
  za: aria_tree("toggle", "Fold or unfold the tree item"),
  zc: aria_tree("fold", "Fold the tree item, or the parent of a leaf"),
  zo: aria_tree("unfold", "Unfold the tree item"),
  "<Space>": { id: "page.item_action", args: { action: "toggle" }, label: "Toggle the item's checkbox, fold or media" },
  "<Enter>": { id: "page.item_action", args: { action: "open" }, label: "Open the item's link, or click the focused element in it" },
  "<C-Enter>": { id: "page.item_action", args: { action: "open_background" }, label: "Open the item's link in a background tab" },
  "<Tab>": { id: "page.item_focus", args: { direction: "next" }, label: "Focus the next element in the item" },
  "<S-Tab>": { id: "page.item_focus", args: { direction: "prev" }, label: "Focus the previous element in the item" },
  v: ENTER_ITEM_VISUAL,
  V: ENTER_ITEM_VISUAL,
  j: item_step("down", "Next item, or scroll down"),
  k: item_step("up", "Previous item, or scroll up"),
  h: aria_tree("left", "Fold, else parent in a tree, else the item to the left", item_step("left", "Item to the left, or scroll left")),
  l: aria_tree("child", "First child in a tree or open it, else the item to the right", item_step("right", "Item to the right, or scroll right")),
  "}": aria_tree("next", "Next sibling in a tree, else the next section", item_step("next_section", "Next section")),
  "{": aria_tree("prev", "Previous sibling in a tree, else the previous section", item_step("prev_section", "Previous section")),
  gg: item_step("first", "First item, or scroll to top"),
  G: item_step("last", "Last item, or scroll to bottom"),
};

// The keys of visual item mode, which selects a range of items from the item where `v` was pressed (the anchor) to the item the cursor keys move to. `v`, `V` or Escape ends the mode back to item mode. Every other key of item mode ends the selection and then runs as in item mode (`MODE_PARENTS`).
const extend_step = (direction: "down" | "up" | "left" | "right" | "first" | "last" | "next_section" | "prev_section", label: string) => ({ id: "page.item", args: { direction, extend: true }, label });
const END_SELECTION = { id: "mode.set", args: { mode: "item" }, label: "End the selection" };
const ITEM_VISUAL_KEYS: ModeBindings = {
  j: extend_step("down", "Extend to the next item"),
  k: extend_step("up", "Extend to the previous item"),
  h: extend_step("left", "Extend to the item on the left"),
  l: extend_step("right", "Extend to the item on the right"),
  "}": extend_step("next_section", "Extend to the next section"),
  "{": extend_step("prev_section", "Extend to the previous section"),
  gg: extend_step("first", "Extend to the first item"),
  G: extend_step("last", "Extend to the last item"),
  "<Space>": { id: "page.item_action", args: { action: "toggle_range" }, label: "Toggle the checkboxes of the range" },
  "<Enter>": { id: "page.item_action", args: { action: "open_range" }, label: "Open the first item here and the rest in background tabs, then end the selection" },
  "<C-Enter>": { id: "page.item_action", args: { action: "open_background" }, label: "Open every selected item in background tabs, then end the selection" },
  o: { id: "page.item", args: { direction: "other_end", extend: true }, label: "Swap the ends of the selection" },
  v: END_SELECTION,
  V: END_SELECTION,
  "<Escape>": { id: "mode.escape" },
  "<C-[>": { id: "mode.escape" },
  "?": { id: "help.whichkey", label: "Show the keys" },
  "<A-?>": { id: "help.whichkey", label: "Show the keys" },
};

// The keys of the tab range of the focused vertical tab strip, which `v` starts there with the browser module on. No page has this mode: the module runs the keys. Motions move the far end of the range through the strip. An action key runs on the whole range, and the strip ends the range at the reply. `x` leaves out the end step. `D` is dropped, so normal mode's close of the active tab never runs on a range: the strip's own `D` row takes it. A key this table does not bind ends the range and goes on as a sidebar key.
const range_move = (action: "down" | "up" | "first" | "last", label: string) => ({ id: "tab.visual", args: { action }, label });
const END_RANGE = { id: "mode.set", args: { mode: "normal" }, label: "End the range" };
// The verbs of the tab range and of the command line's tab rows. Each key runs one `tab.act` action. A verb with `ask` opens the line for that param. One with `ends_range: false` closes tabs, which ends the range by itself.
type TabVerb = { action: string; label: string; args?: Record<string, unknown>; ask?: string; ends_range?: false };
const TAB_VERBS: Record<string, TabVerb> = {
  d: { action: "duplicate", label: "Duplicate the tabs" },
  x: { action: "close", label: "Close the selected tabs", ends_range: false },
  ga: { action: "group", label: "Add the tabs to a group", ask: "group" },
  gA: { action: "group", label: "Put the tabs in a new group" },
  gd: { action: "ungroup", label: "Take the tabs out of their groups" },
  gw: { action: "group_workspace", label: "Move the groups of the tabs to a workspace", ask: "workspace" },
  yy: { action: "copy", args: { format: "plain" }, label: "Copy the tabs as plain addresses" },
  ym: { action: "copy", args: { format: "markdown" }, label: "Copy the tabs as Markdown" },
  yo: { action: "copy", args: { format: "org" }, label: "Copy the tabs as an Org list" },
  yt: { action: "copy", args: { format: "title" }, label: "Copy the tabs as titles" },
  p: { action: "pin", label: "Toggle the pin of the tabs" },
  m: { action: "mute", label: "Toggle the mute of the tabs" },
  r: { action: "reload", label: "Reload the tabs" },
  R: { action: "reload", args: { hard: true }, label: "Reload the tabs, skipping the cache" },
  u: { action: "unload", label: "Unload the tabs" },
  U: { action: "load", label: "Load the tabs" },
  wn: { action: "workspace_new", label: "New workspace with the tabs", ask: "workspace" },
  wm: { action: "workspace", label: SEND_LABEL, ask: "workspace" },
  Wa: { action: "attach", label: "Move the tabs to another window", ask: "window" },
  WD: { action: "detach", label: "Move the tabs to a new window" },
  ba: { action: "bookmark", label: "Bookmark the tabs" },
  bA: { action: "bookmark", label: "Bookmark the tabs, pick the folder", ask: "folder" },
  bd: { action: "unbookmark", label: "Remove the bookmarks of the tabs" },
  // Only the command line's tab rows bind it: the highlighted row is the destination, so the range keys have no place for it. The session fills `to` from that row, and `ask` only lets the key compile with the param still missing.
  M: { action: "move", label: "Move the marked tabs beside this one", ask: "to" },
};
const verb_args = (verb: TabVerb) => ({ action: verb.action, ...verb.args });
// The line takes the focus, which would clear the range, so the range ends first and its tabs stay selected for `tab.act`.
const range_leaf = (key: string) => {
  const verb = TAB_VERBS[key]!;
  const act = { id: "tab.act", args: verb_args(verb), label: verb.label };
  if (verb.ends_range === false) return act;
  return verb.ask === undefined ? [act, END_RANGE] : [{ id: "tab.visual", args: { action: "keep" }, label: verb.label }, END_RANGE, { id: "tab.act", args: { action: verb.action }, prompt: { param: verb.ask } }];
};
const range_verbs = (keys: string[]): ModeBindings => Object.fromEntries(keys.map((key) => [key, range_leaf(key)]));
// The line holds the tab ids itself, so a verb is one step. It keeps its args and, for a verb that asks, the param the line asks for.
const list_verbs = (keys: string[]): ModeBindings =>
  Object.fromEntries(keys.map((key) => [key, { id: "tab.act", args: verb_args(TAB_VERBS[key]!), label: TAB_VERBS[key]!.label, ...(TAB_VERBS[key]!.ask !== undefined && { prompt: { param: TAB_VERBS[key]!.ask! } }) }]));
const TAB_VISUAL_KEYS: ModeBindings = {
  j: range_move("down", "Extend to the next tab"),
  k: range_move("up", "Extend to the previous tab"),
  gg: range_move("first", "Extend to the first tab"),
  G: range_move("last", "Extend to the last tab"),
  ...range_verbs(["d", "x"]),
  D: null,
  ...range_verbs(["ga", "gA", "gd", "gw", "yy", "ym", "yo", "yt", "p", "m", "r", "R", "u", "U"]),
  // Drops the whole `w` group of normal mode, whose other keys act on the window and not on the tabs.
  w: null,
  ...range_verbs(["wn", "wm"]),
  // Drops the whole `W` group of normal mode, as `w` above.
  W: null,
  ...range_verbs(["Wa", "WD", "ba", "bA", "bd"]),
  "<Escape>": { id: "mode.escape" },
  "<C-[>": { id: "mode.escape" },
  "?": { id: "help.whichkey", label: "Show the keys" },
  "<A-?>": { id: "help.whichkey", label: "Show the keys" },
};

// The keys of grab mode. Enter drops where the element is. Escape puts a range input or a draggable element back first and releases a pointer drag where it is. [ and ] halve and double the step.
const GRAB_KEYS: ModeBindings = {
  h: { id: "grab.move", args: { direction: "left" }, label: "Move left" },
  j: { id: "grab.move", args: { direction: "down" }, label: "Move down" },
  k: { id: "grab.move", args: { direction: "up" }, label: "Move up" },
  l: { id: "grab.move", args: { direction: "right" }, label: "Move right" },
  "[": { id: "grab.step", args: { scale: "finer" }, label: "Halve the step" },
  "]": { id: "grab.step", args: { scale: "coarser" }, label: "Double the step" },
  "<Enter>": { id: "grab.drop", label: "Drop" },
  "<Escape>": { id: "grab.cancel", label: "Cancel the grab" },
  "<C-[>": { id: "grab.cancel" },
  "?": { id: "help.whichkey", label: "Show the keys" },
  "<A-?>": { id: "help.whichkey", label: "Show the keys" },
};

// The keys the browser module claims in Firefox's own sidebar: the history, bookmarks and open tabs panels and the vertical tab strip. This mode never runs in a page. The extension writes these rows into the module's state, and the module acts on them with the focus in the sidebar.
const SIDEBAR_KEYS: ModeBindings = {
  j: { id: "sidebar.down", label: "Next row" },
  k: { id: "sidebar.up", label: "Previous row" },
  gg: { id: "sidebar.first", label: "First row" },
  G: { id: "sidebar.last", label: "Last row" },
  "<Enter>": { id: "sidebar.open", label: "Open the row" },
  l: { id: "sidebar.expand", label: "Expand the row" },
  h: { id: "sidebar.collapse", label: "Collapse the row" },
  d: { id: "sidebar.duplicate", label: "Duplicate the tab" },
  x: { id: "sidebar.close_item", label: "Close the tab" },
  // Normal mode's D closes the active tab, which is not the focused row here.
  D: { id: "sidebar.inert" },
  "/": { id: "sidebar.filter", label: "Filter the list" },
  "<Escape>": { id: "sidebar.leave", label: "Leave the sidebar" },
  v: { id: "sidebar.visual", label: "Select a range of tabs" },
  n: { id: "sidebar.find_next", label: "Next tab match" },
  N: { id: "sidebar.find_prev", label: "Previous tab match" },
  "<Space>": { id: "sidebar.select", label: "Select the tab" },
  J: { id: "sidebar.move_down", label: "Move the tabs down" },
  K: { id: "sidebar.move_up", label: "Move the tabs up" },
  M: { id: "sidebar.drop", label: "Drop the selected tabs here" },
};

// The keys the browser module walks Firefox's own menus and panels with. This mode never runs in a page. The extension writes these rows into the module's state. The module leaves Enter and Escape to Firefox while they keep these commands, so they act as Firefox's own keys.
const POPUP_KEYS: ModeBindings = {
  j: { id: "popup.move", args: { direction: "down" }, label: "Next item" },
  k: { id: "popup.move", args: { direction: "up" }, label: "Previous item" },
  h: { id: "popup.move", args: { direction: "left" }, label: "Back" },
  l: { id: "popup.move", args: { direction: "right" }, label: "Open the submenu" },
  gg: { id: "popup.move", args: { direction: "first" }, label: "First item" },
  G: { id: "popup.move", args: { direction: "last" }, label: "Last item" },
  "<Enter>": { id: "popup.activate", label: "Activate the item" },
  "<Escape>": { id: "popup.close", label: "Close the menu" },
  "?": { id: "help.whichkey", label: "Show the keys" },
};

// The keys for Firefox's DevTools, the keys of the pushed DevTools table plus gg, G and ?. This mode never runs in a page. The extension writes these rows into the browser module's state (`keymap_mode_rows_of`), and the module runs them in DevTools.
const DEVTOOLS_KEYS: ModeBindings = {
  j: { id: "devtools.move", args: { direction: "down" }, label: "Next row" },
  k: { id: "devtools.move", args: { direction: "up" }, label: "Previous row" },
  h: { id: "devtools.move", args: { direction: "collapse" }, label: "Collapse the row" },
  l: { id: "devtools.move", args: { direction: "expand" }, label: "Expand the row" },
  gg: { id: "devtools.move", args: { direction: "first" }, label: "First row" },
  G: { id: "devtools.move", args: { direction: "last" }, label: "Last row" },
  f: { id: "devtools.hints", label: "Hints" },
  ";": { id: "devtools.hints", label: "Hints" },
  v: { id: "devtools.visual", label: "Start visual mode" },
  "/": { id: "devtools.search", args: { step: "focus" }, label: "Search the Inspector" },
  n: { id: "devtools.search", args: { step: "next" }, label: "Next match" },
  N: { id: "devtools.search", args: { step: "prev" }, label: "Previous match" },
  gt: { id: "devtools.tool", args: { direction: "next" }, label: "Next tool" },
  gT: { id: "devtools.tool", args: { direction: "prev" }, label: "Previous tool" },
  J: { id: "tab.next", label: "Next tab" },
  K: { id: "tab.prev", label: "Previous tab" },
  ":": { id: "cmdline.open", label: "Command line" },
  "?": { id: "help.whichkey", label: "Show the keys" },
};

// The keys of the command line's list mode, which Tab starts on rows that have actions. They take no text: a letter that no key binds does nothing here, and `i` goes back to typing. `v` and `V` start a range that selects or deselects as the highlight moves, `<C-a>` selects every shown row and `<C-r>` inverts them. The kind modes (`list_tab`, `list_mark`, `list_quickmark`, `list_session`, `list_workspace`, `list_bookmark`, `list_history`, `list_group`, `list_window`) take these keys too (`MODE_PARENTS`).
const LIST_KEYS: ModeBindings = {
  "<Escape>": { id: "mode.escape", label: "Clear the selection, then go back to typing" },
  "<C-c>": { id: "cmdline.close", label: "Close the line (copies when text is selected)" },
  "<C-[>": { id: "mode.escape", label: "Clear the selection, then go back to typing" },
  j: { id: "list.move", args: { to: "next" }, label: "Next row" },
  k: { id: "list.move", args: { to: "prev" }, label: "Previous row" },
  "<ArrowDown>": { id: "list.move", args: { to: "next" }, label: "Next row" },
  "<ArrowUp>": { id: "list.move", args: { to: "prev" }, label: "Previous row" },
  "<Tab>": { id: "cmdline.next_completion", label: "Next row, wrapping" },
  "<S-Tab>": { id: "cmdline.prev_completion", label: "Previous row, wrapping" },
  gg: { id: "list.move", args: { to: "first" }, label: "First row" },
  G: { id: "list.move", args: { to: "last" }, label: "Last row" },
  "<Space>": { id: "list.select", args: { action: "toggle" }, label: "Select or deselect the row" },
  v: { id: "list.select", args: { action: "range" }, label: "Select a range of rows" },
  V: { id: "list.select", args: { action: "unmark_range" }, label: "Deselect a range of rows" },
  "<C-a>": { id: "list.select", args: { action: "all" }, label: "Select every row" },
  "<C-r>": { id: "list.select", args: { action: "invert" }, label: "Invert the selection" },
  "<Enter>": { id: "cmdline.submit" },
  "<S-Enter>": { id: "cmdline.submit", args: { where: "tab" }, label: "Run and open in a new tab" },
  i: { id: "list.leave", args: { to: "type" }, label: "Back to typing" },
  "/": { id: "list.leave", args: { to: "type" }, label: "Back to typing" },
  q: { id: "list.leave", args: { to: "close" }, label: "Close the line" },
  "?": { id: "list.keys", label: "Show the keys" },
};

// The letters for tab rows: the verbs of the tab range, and `c`, which reopens in a container. They act on the selected rows, or on the highlighted one when none is selected.
const LIST_TAB_KEYS: ModeBindings = {
  ...list_verbs(["d", "x", "ga", "gA", "gd", "gw", "yy", "ym", "yo", "yt", "p", "m", "r", "R", "u", "U", "wn", "wm", "Wa", "WD", "ba", "bA", "bd", "M"]),
  c: { id: "tab.act", args: { action: "reopen" }, prompt: { param: "container" }, label: "Reopen the tabs in a container" },
};

// The letter for mark rows and for quickmark rows: `x` deletes the selected rows, or the highlighted one when none is selected. The prompt only lets the key compile with its param missing: the list names the rows.
const LIST_MARK_KEYS: ModeBindings = { x: { id: "mark.delete", prompt: { param: "mark" }, label: "Delete the marks" } };
const LIST_QUICKMARK_KEYS: ModeBindings = { x: { id: "quickmark.delete", prompt: { param: "quickmark" }, label: "Delete the quickmarks" } };
// The letters for session rows: `x` deletes the selected rows, or the highlighted one. `r` renames the highlighted row only, because one new name cannot serve many rows, and its prompt opens the value picker for `to`.
const LIST_SESSION_KEYS: ModeBindings = {
  x: { id: "session.delete", prompt: { param: "name" }, label: "Delete the sessions" },
  r: { id: "session.rename", prompt: { param: "to" }, label: "Rename the highlighted session" },
};
// The letters for workspace rows: `x` closes the selected rows, or the highlighted one. `r` and `n` act on the highlighted row only, because one new name or number cannot serve many rows, and their prompts open the value picker. `n` clears the marks, because a number can swap two numeric names. It takes the row's number, and a workspace that holds the number takes the old one.
const LIST_WORKSPACE_KEYS: ModeBindings = {
  x: { id: "workspace.close", prompt: { param: "name" }, label: "Close the workspaces" },
  r: { id: "workspace.rename", prompt: { param: "name" }, label: "Rename the highlighted workspace" },
  n: { id: "workspace.number", prompt: { param: "number" }, label: "Number the highlighted workspace" },
};

// The letters for bookmark rows: `x` removes and `M` moves the selected rows, or the highlighted one, and `M` opens the folder picker. `r` and `e` act on the highlighted row only, because one new title or address cannot serve many rows, and their prompts open the value picker. Each acts on every copy of the row's address, except that `x` on a `bookmark` or `bookmark.remove` line with `--folder=` removes only the copies inside that folder.
const LIST_BOOKMARK_KEYS: ModeBindings = {
  x: { id: "bookmark.remove", prompt: { param: "id" }, label: "Remove the bookmarks" },
  r: { id: "bookmark.rename", prompt: { param: "title" }, label: "Rename the highlighted bookmark" },
  e: { id: "bookmark.edit_url", prompt: { param: "url" }, label: "Change the address of the highlighted bookmark" },
  M: { id: "bookmark.move", prompt: { param: "folder" }, label: "Move the bookmarks to a folder" },
};

// The letter for history rows: `x` deletes every visit of the selected addresses, or of the highlighted one. In a mixed list (`open`, the finder) only the history rows take it.
const LIST_HISTORY_KEYS: ModeBindings = { x: { id: "history.delete", prompt: { param: "url" }, label: "Delete the pages from history" } };

// The letters for group rows: `x` closes the selected groups and their tabs, or the highlighted group. `r` renames the highlighted group only, because one title cannot serve many rows, and its prompt opens the value picker.
const LIST_GROUP_KEYS: ModeBindings = {
  x: { id: "tabgroup.close", prompt: { param: "id" }, label: "Close the groups and their tabs" },
  r: { id: "tabgroup.name", prompt: { param: "title" }, label: "Rename the highlighted group" },
};

// The letter for window rows: `x` closes the selected windows with their tabs, or the highlighted one.
const LIST_WINDOW_KEYS: ModeBindings = { x: { id: "window.close", prompt: { param: "id" }, label: "Close the windows" } };

// The hints that pick a player or a control, and the command line. A normal key that is not about media stays out, so its letter reaches the site (`t` is YouTube's theater mode).
const MEDIA_KEYS_OF_NORMAL: readonly string[] = ["f", ":", "A", ";M", ";m", ";ym"];

// Each child mode takes the keys of its parent that it does not bind itself (`src/shared/keys/mode_parents.ts`).
const MODE_PARENTS: KeymapConfig["mode_parents"] = { item: { parent: "normal" }, media: { parent: "normal", only: MEDIA_KEYS_OF_NORMAL }, item_visual: { parent: "item", leave: true }, tab_visual: { parent: "normal", leave: true }, list_tab: { parent: "list" }, list_mark: { parent: "list" }, list_quickmark: { parent: "list" }, list_session: { parent: "list" }, list_workspace: { parent: "list" }, list_bookmark: { parent: "list" }, list_history: { parent: "list" }, list_group: { parent: "list" }, list_window: { parent: "list" } };

export const DEFAULT_KEYMAP: KeymapConfig = { ...BASE_SECTIONS, media: MEDIA_KEYS, grab: GRAB_KEYS, sidebar: SIDEBAR_KEYS, popup: POPUP_KEYS, devtools: DEVTOOLS_KEYS, item: ITEM_KEYS, item_visual: ITEM_VISUAL_KEYS, tab_visual: TAB_VISUAL_KEYS, list: LIST_KEYS, list_tab: LIST_TAB_KEYS, list_mark: LIST_MARK_KEYS, list_quickmark: LIST_QUICKMARK_KEYS, list_session: LIST_SESSION_KEYS, list_workspace: LIST_WORKSPACE_KEYS, list_bookmark: LIST_BOOKMARK_KEYS, list_history: LIST_HISTORY_KEYS, list_group: LIST_GROUP_KEYS, list_window: LIST_WINDOW_KEYS, mode_parents: MODE_PARENTS };
