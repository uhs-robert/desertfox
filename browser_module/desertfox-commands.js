// Generated from browser_module/sources/commands.js by tools/build_browser_module.ts (just browser-module). Do not edit: change the source and build again.
"use strict";
(() => {
  // src/shared/config/storage_keys.ts
  var BROWSER_MODULE_SNAPSHOT_KEYMAP_STORAGE_KEY = "desertfox_browser_module_snapshot_keymap";
  var BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY = "desertfox_browser_module_snapshot_config";
  var BROWSER_MODULE_SNAPSHOT_THEME_STORAGE_KEY = "desertfox_browser_module_snapshot_theme";
  var BROWSER_MODULE_SNAPSHOT_WHICH_KEY_STORAGE_KEY = "desertfox_browser_module_snapshot_which_key";

  // src/shared/firefox_pages.ts
  var FIREFOX_PAGE_ADDRESSES = {
    settings: "about:preferences",
    "settings-general": "about:preferences#general",
    "settings-home": "about:preferences#home",
    "settings-search": "about:preferences#search",
    "settings-privacy": "about:preferences#privacy",
    "settings-sync": "about:preferences#sync",
    addons: "about:addons",
    downloads: "about:downloads",
    config: "about:config",
    profiles: "about:profiles",
    support: "about:support",
    debugging: "about:debugging#/runtime/this-firefox",
    logins: "about:logins",
    processes: "about:processes",
    memory: "about:memory",
    policies: "about:policies",
    crashes: "about:crashes",
    protections: "about:protections",
    cache: "about:cache"
  };
  var MODULE_ONLY_FIREFOX_PAGES = ["addons-shortcuts"];
  var FIREFOX_PAGES = [...Object.keys(FIREFOX_PAGE_ADDRESSES), ...MODULE_ONLY_FIREFOX_PAGES];
  var HOST_ONLY_FIREFOX_PAGES = ["logins"];
  var MODULE_FIREFOX_PAGES = FIREFOX_PAGES.filter((page) => !HOST_ONLY_FIREFOX_PAGES.includes(page));

  // src/shared/mark_names.ts
  var MARK_ADD_KEY = /^[a-zA-Z]$/;
  var MARK_JUMP_KEY = /^[a-zA-Z'`]$/;

  // src/shared/media.ts
  var FRAME_RULE = { step: 1 / 30, min: 0, max: Infinity, reset: 0 };

  // src/shared/bundles.ts
  var BUNDLE_NAMES = ["hints", "caret", "whichkey", "cmdline", "ui", "page", "text", "editor", "site_actions", "grab", "vim", "item", "item_act", "tree", "next_page", "vim_virtual", "vim_rich", "vim_block", "vim_editor"];

  // src/shared/keys/token.ts
  var MODIFIER_KEY_NAMES = /* @__PURE__ */ new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "OS", "CapsLock", "Dead", "Unidentified", "Process"]);
  var is_letter = (char) => char.toLowerCase() !== char.toUpperCase();
  function format_token(mods, name) {
    return mods === "" && [...name].length > 1 ? `<${name}>` : mods === "" ? name : `<${mods}-${name}>`;
  }
  function event_to_token(event) {
    let key = event.key;
    if (MODIFIER_KEY_NAMES.has(key)) return null;
    if (key === " ") key = "Space";
    const is_single_char = [...key].length === 1;
    const has_command_modifier = event.ctrlKey || event.altKey || event.metaKey;
    let shift = event.shiftKey;
    if (is_single_char) {
      if (has_command_modifier && is_letter(key) && !/^[a-z]$/i.test(key)) {
        const code_letter = /^Key([A-Z])$/.exec(event.code);
        if (code_letter) key = code_letter[1];
      }
      if (is_letter(key)) {
        if (has_command_modifier) key = key.toLowerCase();
        else shift = false;
      } else {
        shift = false;
      }
    }
    const mods = (event.altKey ? "A" : "") + (event.ctrlKey ? "C" : "") + (event.metaKey ? "M" : "") + (shift ? "S" : "");
    return format_token(mods, key);
  }

  // src/shared/browser_module_protocol.ts
  var MAX_KEY_CHARS = 24;
  var MAX_COUNT = 999999;
  var FIELD_DIRECTIONS = ["next", "prev"];
  var HEADING_DIRECTIONS = ["next", "prev", "first", "last", "next_block", "prev_block"];
  var ALIGN_POSITIONS = ["top", "center", "bottom"];
  var POSITION_OPS = ["mark.set", "mark.jump", "mark.next", "mark.prev", "jump.push", "jump.older", "jump.newer"];
  var PANE_REGIONS = ["sidebar", "page", "split", "devtools"];
  var SIDEBAR_PANELS = ["bookmarks", "history", "synced_tabs", "open_tabs", "ai_chat"];
  var MAX_ADDON_ID_CHARS = 128;
  var ADDON_ID_PATTERN = "^(\\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\\}|[A-Za-z0-9._-]*@[A-Za-z0-9._-]+)$";
  var is_addon_id = (value) => typeof value === "string" && value.length <= MAX_ADDON_ID_CHARS && new RegExp(ADDON_ID_PATTERN).test(value);
  var DOCUMENT_UUID_PATTERN = "^[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$";
  var CHAT_PROMPTS = ["summarize", "explain", "quiz", "proofread"];
  var MAX_CHAT_TEXT_CHARS = 8192;
  var is_chat_text = (value) => typeof value === "string" && value.length > 0 && [...value].length <= MAX_CHAT_TEXT_CHARS && !/[\p{Cc}\p{Cf}]/u.test(value.replaceAll("\n", ""));
  var MAX_RESIZE_STEPS = 20;
  var PANE_RESIZE_AXES = ["width", "height"];
  var PANE_DIRECTIONS = ["left", "right", "down"];
  var PANE_FOCUS_DIRECTIONS = ["left", "right", "up", "down"];
  var PANE_MOVE_DIRECTIONS = ["left", "right", "down"];
  var PAGE_HINT_ACTIONS = ["follow", "tab", "background", "yank", "window", "focus", "hover", "double_click", "download", "copy_text", "copy_html", "copy_selector", "copy_image", "caret", "visual", "inspect", "grab", "media_mode", "grab_move", "item", "context_menu"];
  var PAGE_HINT_FILTERS = ["links", "images", "buttons", "every", "prose", "inputs", "scrollable", "headings", "swipeable", "frames", "media", "draggable", "drop", "lists"];
  var FIREFOX_PAGE_WHERE = ["tab", "here"];
  var VISUAL_REPORT_MODES = ["normal", "caret", "visual", "visual_line", "item", "item_visual"];
  var MACRO_MODES = ["caret", "visual", "visual_line", "item", "item_visual", "media"];
  var MODE_REPLAY_NOT_HERE = "No mode of the module replays the step";
  var MODULE_NOTICE_IDS = ["copied_chars", "media_playing", "media_paused", "media_speed", "media_volume", "media_volume_muted", "media_seek", "media_pip_on", "media_pip_off", "media_fullscreen_on", "media_fullscreen_off", "media_none", "media_no_video", "media_play_blocked", "media_pip_refused", "media_fullscreen_refused", "media_failed", "media_no_next", "media_no_previous", "media_count_refused", "grab_dropped", "grab_ignored", "media_muted", "media_unmuted", "media_loop_on", "media_loop_off", "media_captions_on", "media_captions_off", "media_no_captions", "media_frame", "media_no_quality", "media_mode_on", "media_info", "grab_keys", "grab_step", "grab_step_range", "item_not_here", "item_no_link", "item_range_refused", "pane_none_left", "pane_none_right", "pane_none_up", "pane_none_down", "pane_stayed", "page_no_next", "page_no_previous", "chat_too_long", "chat_refused"];
  var is_notice_id = (value) => MODULE_NOTICE_IDS.includes(value);
  var MAX_NOTICE_COUNT = 1e6;
  var MAX_NOTICE_COUNTS = 6;
  var MAX_DEVTOOLS_KEY_ROWS = 16;
  var MAX_DEVTOOLS_VISUAL_ROWS = 16;
  var is_devtools_key = (key) => typeof key === "string" && [...key].length === 1 && !/[\s\p{Cc}\p{Cf}]/u.test(key);
  function devtools_keys_problem(value) {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_DEVTOOLS_KEY_ROWS) return `must be a list of 1 to ${MAX_DEVTOOLS_KEY_ROWS} rows`;
    const seen = /* @__PURE__ */ new Set();
    for (const row of value) {
      if (!is_record(row) || !is_devtools_key(row.key) || typeof row.action !== "string" || seen.has(row.key)) return "rows need one-character keys, each once, and an action";
      seen.add(row.key);
    }
    return void 0;
  }
  function devtools_visual_keys_problem(value) {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_DEVTOOLS_VISUAL_ROWS) return `must be a list of 1 to ${MAX_DEVTOOLS_VISUAL_ROWS} rows`;
    const seen = /* @__PURE__ */ new Set();
    for (const row of value) {
      if (!is_record(row) || !is_devtools_key(row.key) || typeof row.op !== "string" || seen.has(row.key)) return "rows need one-character keys, each once, and an op";
      seen.add(row.key);
    }
    return void 0;
  }
  var MODULE_COMMAND_ARGS = {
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
    "media.act": { action: "media_action", value: "media_value", times: "optional_int" }
  };
  var CAPTURE_NATIVES = {
    "mark.add": { param: "key", sample: "a" },
    "mark.jump": { param: "key", sample: "a" }
  };
  var JUMP_DIRECTIONS = ["older", "newer"];
  var ZOOM_STEPS = ["in", "out", "reset"];
  var MAX_ZOOM_TIMES = 10;
  var MAX_HISTORY_STEPS = MAX_COUNT;
  var MODULE_MEDIA_ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen", "skip", "enter", "mute", "loop", "captions", "frame", "info"];
  var MODULE_MEDIA_VALUES = ["up", "down", "reset", "end", "percent", "next", "previous"];
  var MODULE_MODES = ["ignore", "insert"];
  var START_MODES = ["caret", "visual", "visual_line", "insert", "ignore"];
  var MEDIA_KEY_ACTIONS = [...MODULE_MEDIA_ACTIONS.filter((action) => action !== "enter"), "leave", "quality", "which_key"];
  var MAX_REPLAY_TABS = 32;
  function replay_of(value) {
    if (!is_record(value) || !Array.isArray(value.tabs) || value.tabs.length > MAX_REPLAY_TABS || !value.tabs.every((tab) => Number.isSafeInteger(tab) && tab >= 0)) return void 0;
    return { tabs: [...value.tabs], ...value.finished === true && { finished: true } };
  }
  var MAX_SEQUENCE_KEYS = 8;
  var MAX_TREE_BYTES = 32 * 1024;
  var bad = (problem) => ({ ok: false, problem });
  var is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  var is_module_command_id = (id) => typeof id === "string" && Object.hasOwn(MODULE_COMMAND_ARGS, id);
  var is_key_token = (key) => typeof key === "string" && key.length > 0 && key.length <= MAX_KEY_CHARS && !/[\s\p{Cc}\p{Cf}]/u.test(key);
  var VIM_FIELD_PLACES = ["history", "bookmarks"];
  var VIM_FIELD_OPS = ["keys", "back"];
  var MAX_VIM_FIELD_TEXT = 1e3;
  var MAX_VIM_FIELD_KEYS = 16;
  var is_vim_field_keys = (value) => typeof value === "string" && (value === "" || value.split(" ").length <= MAX_VIM_FIELD_KEYS && value.split(" ").every(is_key_token));
  var is_vim_field_text = (value) => typeof value === "string" && value.length <= MAX_VIM_FIELD_TEXT && !/[\r\n]/.test(value);
  function is_every_count(list) {
    for (let index = 0; index < list.length; index++) if (typeof list[index] !== "number" || arg_problem("notice_count", list[index]) !== void 0) return false;
    return true;
  }
  function arg_problem(kind, value) {
    if (kind === "devtools_keys") return devtools_keys_problem(value);
    if (kind === "devtools_visual_keys") return devtools_visual_keys_problem(value);
    if (kind === "text") return typeof value === "string" ? void 0 : "must be text";
    if (kind === "axis") return value === "x" || value === "y" ? void 0 : "must be x or y";
    if (kind === "region") return PANE_REGIONS.some((region) => region === value) ? void 0 : `must be one of ${PANE_REGIONS.join(", ")}`;
    if (kind === "sidebar_panel") return SIDEBAR_PANELS.some((panel) => panel === value) ? void 0 : `must be one of ${SIDEBAR_PANELS.join(", ")}`;
    if (kind === "addon_id") return is_addon_id(value) ? void 0 : "must be an add-on id";
    if (kind === "chat_prompt") return CHAT_PROMPTS.some((prompt) => prompt === value) ? void 0 : `must be one of ${CHAT_PROMPTS.join(", ")}`;
    if (kind === "document_uuid") return typeof value === "string" && new RegExp(DOCUMENT_UUID_PATTERN).test(value) ? void 0 : "must be a document id";
    if (kind === "bundle") return BUNDLE_NAMES.some((name) => name === value) ? void 0 : "must be a bundle of DesertFox";
    if (kind === "chat_text") return is_chat_text(value) ? void 0 : "must be plain text of at most 8192 characters";
    if (kind === "direction") return PANE_DIRECTIONS.some((direction) => direction === value) ? void 0 : `must be one of ${PANE_DIRECTIONS.join(", ")}`;
    if (kind === "focus_direction") return PANE_FOCUS_DIRECTIONS.some((direction) => direction === value) ? void 0 : `must be one of ${PANE_FOCUS_DIRECTIONS.join(", ")}`;
    if (kind === "resize_axis") return PANE_RESIZE_AXES.some((axis) => axis === value) ? void 0 : `must be one of ${PANE_RESIZE_AXES.join(", ")}`;
    if (kind === "move_direction") return PANE_MOVE_DIRECTIONS.some((direction) => direction === value) ? void 0 : `must be one of ${PANE_MOVE_DIRECTIONS.join(", ")}`;
    if (kind === "page_hint_action") return PAGE_HINT_ACTIONS.some((action) => action === value) ? void 0 : `must be one of ${PAGE_HINT_ACTIONS.join(", ")}`;
    if (kind === "page_hint_filter") return value === void 0 || PAGE_HINT_FILTERS.some((filter) => filter === value) ? void 0 : `must be one of ${PAGE_HINT_FILTERS.join(", ")}`;
    if (kind === "field_direction") return FIELD_DIRECTIONS.some((each) => each === value) ? void 0 : `must be one of ${FIELD_DIRECTIONS.join(", ")}`;
    if (kind === "heading_direction") return HEADING_DIRECTIONS.some((each) => each === value) ? void 0 : `must be one of ${HEADING_DIRECTIONS.join(", ")}`;
    if (kind === "align_position") return ALIGN_POSITIONS.some((each) => each === value) ? void 0 : `must be one of ${ALIGN_POSITIONS.join(", ")}`;
    if (kind === "mark_add_key") return typeof value === "string" && MARK_ADD_KEY.test(value) ? void 0 : "must be one letter";
    if (kind === "mark_jump_key") return typeof value === "string" && MARK_JUMP_KEY.test(value) ? void 0 : "must be one letter or a previous-position key";
    if (kind === "jump_direction") return JUMP_DIRECTIONS.some((each) => each === value) ? void 0 : `must be one of ${JUMP_DIRECTIONS.join(", ")}`;
    if (kind === "position_op") return POSITION_OPS.some((each) => each === value) ? void 0 : `must be one of ${POSITION_OPS.join(", ")}`;
    if (kind === "start_mode") return START_MODES.some((mode) => mode === value) ? void 0 : `must be one of ${START_MODES.join(", ")}`;
    if (kind === "module_mode") return MODULE_MODES.some((mode) => mode === value) ? void 0 : `must be one of ${MODULE_MODES.join(", ")}`;
    if (kind === "firefox_page") return MODULE_FIREFOX_PAGES.some((page) => page === value) ? void 0 : "must be a page from the list";
    if (kind === "visual_mode") return VISUAL_REPORT_MODES.some((mode) => mode === value) ? void 0 : `must be one of ${VISUAL_REPORT_MODES.join(", ")}`;
    if (kind === "macro_mode") return MACRO_MODES.some((mode) => mode === value) ? void 0 : `must be one of ${MACRO_MODES.join(", ")}`;
    if (kind === "optional_open_where") return value === void 0 || FIREFOX_PAGE_WHERE.some((where) => where === value) ? void 0 : `must be one of ${FIREFOX_PAGE_WHERE.join(", ")}`;
    if (kind === "optional_text") return value === void 0 || typeof value === "string" ? void 0 : "must be text";
    if (kind === "media_action") return MODULE_MEDIA_ACTIONS.some((action) => action === value) ? void 0 : `must be one of ${MODULE_MEDIA_ACTIONS.join(", ")}`;
    if (kind === "media_value") return value === void 0 || MODULE_MEDIA_VALUES.some((each) => each === value) ? void 0 : `must be one of ${MODULE_MEDIA_VALUES.join(", ")}`;
    if (kind === "zoom_step") return ZOOM_STEPS.some((step) => step === value) ? void 0 : `must be one of ${ZOOM_STEPS.join(", ")}`;
    if (kind === "vim_field_place") return VIM_FIELD_PLACES.some((place) => place === value) ? void 0 : `must be one of ${VIM_FIELD_PLACES.join(", ")}`;
    if (kind === "vim_field_op") return VIM_FIELD_OPS.some((op) => op === value) ? void 0 : `must be one of ${VIM_FIELD_OPS.join(", ")}`;
    if (kind === "vim_field_keys") return is_vim_field_keys(value) ? void 0 : `must be at most ${MAX_VIM_FIELD_KEYS} key tokens`;
    if (kind === "vim_field_text") return is_vim_field_text(value) ? void 0 : `must be one line of at most ${MAX_VIM_FIELD_TEXT} characters`;
    if (kind === "zoom_times") return Number.isInteger(value) && value >= 1 && value <= MAX_ZOOM_TIMES ? void 0 : `must be a whole number from 1 to ${MAX_ZOOM_TIMES}`;
    if (kind === "history_steps") return Number.isInteger(value) && value !== 0 && Math.abs(value) <= MAX_HISTORY_STEPS ? void 0 : `must be a whole number that is not 0, at most ${MAX_HISTORY_STEPS} either way`;
    if (kind === "module_notice") return is_notice_id(value) ? void 0 : "must be a notice from the list";
    if (kind === "notice_count") return value === void 0 || Number.isInteger(value) && value >= 0 && value <= MAX_NOTICE_COUNT ? void 0 : `must be a whole number from 0 to ${MAX_NOTICE_COUNT}`;
    if (kind === "notice_counts") return value === void 0 || Array.isArray(value) && value.length <= MAX_NOTICE_COUNTS && is_every_count(value) ? void 0 : `must be at most ${MAX_NOTICE_COUNTS} whole numbers from 0 to ${MAX_NOTICE_COUNT}`;
    if (kind === "optional_int" && value === void 0) return void 0;
    if (typeof value !== "number" || !Number.isFinite(value)) return "must be a number";
    if (kind === "step") return Number.isInteger(value) && value !== 0 && Math.abs(value) <= MAX_RESIZE_STEPS ? void 0 : `must be a whole number of 1 to ${MAX_RESIZE_STEPS} steps, either way`;
    return (kind === "int" || kind === "optional_int") && !Number.isInteger(value) ? "must be a whole number" : void 0;
  }
  function check_module_args(id, args) {
    const kinds = MODULE_COMMAND_ARGS[id];
    if (!is_record(args)) return bad("args must be a table");
    const picked = {};
    for (const [name, kind] of Object.entries(kinds)) {
      const problem = arg_problem(kind, args[name]);
      if (problem !== void 0) return bad(`${id} ${name} ${problem}`);
      picked[name] = args[name];
    }
    return { ok: true, value: picked };
  }
  function runs_leaf(token, leaf) {
    if (!is_module_command_id(leaf.native)) return false;
    const captured = leaf.capture === void 0 ? void 0 : CAPTURE_NATIVES[leaf.native];
    if (leaf.capture !== void 0 && (captured === void 0 || captured.param !== leaf.capture || token !== "")) return false;
    if (captured !== void 0 && is_record(leaf.args) && Object.hasOwn(leaf.args, captured.param)) return false;
    const checked_args = captured === void 0 ? leaf.args : is_record(leaf.args) ? { ...leaf.args, [captured.param]: captured.sample } : leaf.args;
    if (!check_module_args(leaf.native, checked_args).ok) return false;
    const rule = leaf.count_rule;
    return rule === void 0 || rule === "repeat" || is_record(rule) && typeof rule.param === "string" && Object.hasOwn(MODULE_COMMAND_ARGS[leaf.native], rule.param);
  }
  function tree_problem(node, depth) {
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
      if (problem !== void 0) return problem;
    }
    return void 0;
  }
  function kept_tree(node) {
    const children = Object.fromEntries(Object.entries(node.children).flatMap(([token, child]) => {
      if (typeof child === "string") return [[token, child]];
      if ("native" in child) return runs_leaf(token, child) ? [[token, child]] : [];
      const kept = kept_tree(child);
      const emptied = Object.keys(kept.children).length === 0 && Object.keys(child.children).length > 0;
      return emptied ? [] : [[token, kept]];
    }));
    return { ...node, children };
  }
  function key_paths_problem(paths, name) {
    return paths === void 0 || Array.isArray(paths) ? void 0 : `the ${name} keys are not key paths`;
  }
  var is_key_path = (path) => typeof path === "string" && path.split(" ").length <= MAX_SEQUENCE_KEYS && path.split(" ").every(is_key_token);
  var kept_paths = (paths) => paths?.filter(is_key_path);
  function validate_scope_tree(value) {
    const size = json_bytes(value);
    if (size === void 0) return bad("the tree is not plain data");
    if (size > MAX_TREE_BYTES) return bad("the tree is too large");
    const root = value;
    const problem = tree_problem(value, 0) ?? key_paths_problem(root.line_keys, "line") ?? key_paths_problem(root.hint_keys, "hint") ?? key_paths_problem(root.find_keys, "find");
    if (problem !== void 0) return bad(problem);
    const { register_keys, records_keys, records_private_keys, line_keys, hint_keys, find_keys, ...rest } = kept_tree(value);
    const paths = { line_keys: kept_paths(line_keys), hint_keys: kept_paths(hint_keys), find_keys: kept_paths(find_keys) };
    return { ok: true, value: { ...rest, ...paths.line_keys && { line_keys: paths.line_keys }, ...paths.hint_keys && { hint_keys: paths.hint_keys }, ...paths.find_keys && { find_keys: paths.find_keys }, ...register_keys === true && { register_keys }, ...records_keys === true && { records_keys }, ...records_private_keys === true && { records_private_keys } } };
  }
  var MAX_KIND_BYTES = 64 * 1024;
  var MESSAGE_ENVELOPE_BYTES = 512;
  var CHAT_ASK_BYTES = MAX_CHAT_TEXT_CHARS * 4 + MESSAGE_ENVELOPE_BYTES + 512;
  var MAX_HELD_KEY_CHARS = 32;
  var MAX_LINE_KEYS = 64;
  function json_bytes(value) {
    try {
      const text = JSON.stringify(value);
      return text === void 0 ? void 0 : new TextEncoder().encode(text).length;
    } catch {
      return void 0;
    }
  }
  var MAX_SNAPSHOT_BYTES = 512 * 1024;
  var SNAPSHOT_PARTS = {
    // The stored compiled keymap with its site rules, as an object, so storage holds it with no escaping. Only the outline is checked here: the shim runs `current_keymap` on it before use.
    keymap: { key: BROWSER_MODULE_SNAPSHOT_KEYMAP_STORAGE_KEY, max_bytes: MAX_SNAPSHOT_BYTES, value_ok: (value) => is_record(value) && typeof value.format_version === "number" && is_record(value.modes) && (value.site_rules === void 0 || Array.isArray(value.site_rules)) },
    // The stored config status (CONFIG_STATUS_STORAGE_KEY).
    config: { key: BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, max_bytes: 64 * 1024, value_ok: is_record },
    // The stored theme (THEME_STORAGE_KEY).
    theme: { key: BROWSER_MODULE_SNAPSHOT_THEME_STORAGE_KEY, max_bytes: 16 * 1024, value_ok: (value) => is_record(value) && is_record(value.dark) && is_record(value.light) },
    // The which-key panel of normal mode with no prefix.
    which_key: { key: BROWSER_MODULE_SNAPSHOT_WHICH_KEY_STORAGE_KEY, max_bytes: 128 * 1024, value_ok: (value) => is_record(value) && Array.isArray(value.title) && Array.isArray(value.rows) }
  };
  var SNAPSHOT_PART_NAMES = Object.keys(SNAPSHOT_PARTS);

  // src/shared/browser_module_mode_entries.ts
  var MODE_ENTRIES = {
    caret: { native: "mode.caret", args: {} },
    visual: { native: "mode.visual", args: { line: 0 } },
    visual_line: { native: "mode.visual", args: { line: 1 } }
  };
  var START_MODE_ENTRIES = {
    ...MODE_ENTRIES,
    insert: { native: "mode.set", args: { mode: "insert" } },
    ignore: { native: "mode.set", args: { mode: "ignore" } }
  };

  // src/shared/prefix_tree.ts
  var COMPILED_KEYMAP_VERSION = 20;
  var ANY_KEY = "";

  // src/shared/register_names.ts
  var REGISTER_KEY = /^[A-Za-z"*+_/]$/;

  // src/shared/keys/matcher.ts
  var MAX_COUNT_DIGITS = 6;
  var COUNT_MODES = ["normal", "caret", "visual", "visual_line", "media", "item", "item_visual", "vim"];
  function create_matcher(keymap, frees) {
    let walk_mode = "";
    let node;
    let typed = [];
    let count_digits = "";
    let register_keys_ = "";
    let keys = [];
    let held;
    const reset = () => {
      node = held = void 0;
      keys = typed = [];
      count_digits = register_keys_ = "";
    };
    const passes_ = (mode, token) => mode === "normal" && typed.length === 0 && count_digits + register_keys_ === "" && frees?.(token) === true;
    const walk = (mode, token) => {
      if (mode !== walk_mode) {
        reset();
        walk_mode = mode;
      }
      const root = keymap.modes[mode];
      if (!root) return { kind_: "no_match" };
      node ??= root;
      if (passes_(mode, token)) return reset(), { kind_: "no_match" };
      keys = [...keys, token];
      const progress = () => ({ ...count_digits && { count: Number(count_digits) }, ...register_keys_ && { register_keys_ }, keys });
      const awaiting_name = register_keys_ === '"';
      if (awaiting_name || token === '"' && !register_keys_ && mode !== "media" && mode !== "item" && mode !== "item_visual" && COUNT_MODES.includes(mode) && typed.length === 0 && !root.children[token]) {
        if (awaiting_name && !REGISTER_KEY.test(token)) return reset(), { kind_: "no_match" };
        register_keys_ += token;
        return { kind_: "pending", node: root, typed_: typed, ...progress() };
      }
      const is_digit = /^[0-9]$/.test(token);
      const key_is_count_digit = COUNT_MODES.includes(mode) && typed.length === 0 && is_digit && count_digits.length < MAX_COUNT_DIGITS && (count_digits !== "" || token !== "0" && !root.children[token]);
      if (key_is_count_digit) {
        count_digits += token;
        return { kind_: "pending", node: root, typed_: typed, ...progress() };
      }
      const typed_char = token === "<Space>" ? " " : token;
      if (token === "<Space>" && mode !== "insert" && typed.length > 0 && !count_digits && !register_keys_ && !node.children[token] && !node.children[ANY_KEY]) {
        if (held) return reset(), { kind_: "no_match", ended_: true };
        held = { node, typed, keys: keys = keys.slice(0, -1) };
        return { kind_: "pending", node, typed_: typed, keys, held_: typed };
      }
      const next = node.children[token] ?? ([...typed_char].length === 1 ? node.children[ANY_KEY] : void 0);
      const info = progress();
      if (!next) {
        reset();
        return { kind_: "no_match" };
      }
      if (next.kind === "leaf") {
        const kept = held;
        reset();
        const register = info.register_keys_?.[1];
        const fill = (step) => step.capture || register && step.register ? { ...step, invocation: { ...step.invocation, args: { ...step.invocation.args, ...step.capture && { [step.capture]: typed_char }, ...register && step.register && { register } } } } : step;
        if (kept) ({ node, typed, keys } = held = kept);
        return { kind_: "match", leaf: { ...next, steps: next.steps.map(fill) }, ...info, ...kept && { held_: kept.typed, keys: kept.keys } };
      }
      node = next;
      typed = [...typed, token];
      return { kind_: "pending", node: next, typed_: typed, ...info, ...held && { held_: held.typed } };
    };
    const feed = (mode, token) => {
      const in_progress = typed.length > 0 || count_digits + register_keys_ !== "";
      const result = walk(mode, token);
      return result.kind_ === "no_match" && in_progress && !result.ended_ ? walk(mode, token) : result;
    };
    const binds_after_ = (mode, ahead, token) => {
      const saved = [walk_mode, node, typed, count_digits, register_keys_, keys, held];
      let result = { kind_: "no_match" };
      for (const key of [...ahead, token]) {
        if (result.kind_ === "match") break;
        result = feed(mode, key);
      }
      [walk_mode, node, typed, count_digits, register_keys_, keys, held] = saved;
      return result.kind_ !== "no_match" || !!result.ended_;
    };
    return { feed, reset, binds_after_, passes_ };
  }

  // src/shared/browser_module_scope.ts
  function matcher_keymap_of(tree) {
    const branch = (node) => ({ kind: "branch", children: Object.fromEntries(Object.entries(node.children).map(([token, child]) => [token, typeof child === "string" || "native" in child ? { kind: "leaf", steps: [], scope: child } : branch(child)])) });
    return { format_version: COMPILED_KEYMAP_VERSION, modes: { normal: branch(tree) }, mode_indicator: "off", which_key_delay_ms: 0, toast_ms: 0, toast_error_ms: 0 };
  }
  function rows_matcher_keymap_of(mode, rows) {
    const root = { kind: "branch", children: {} };
    const put = (at, token, node) => void Object.defineProperty(at.children, token, { value: node, enumerable: true, writable: true, configurable: true });
    for (const { keys, op } of rows) {
      let at = root;
      for (const token of keys.slice(0, -1)) {
        if (!Object.hasOwn(at.children, token)) put(at, token, { kind: "branch", children: {} });
        at = at.children[token];
      }
      const leaf = { kind: "leaf", steps: [], op };
      put(at, keys.at(-1), leaf);
    }
    return { format_version: COMPILED_KEYMAP_VERSION, modes: { [mode]: root }, mode_indicator: "off", which_key_delay_ms: 0, toast_ms: 0, toast_error_ms: 0 };
  }
  var ANY_ELEMENT_FILTERS = [void 0, "all", "clickable"];
  var LINK_FILTERS = [...ANY_ELEMENT_FILTERS, "links"];

  // browser_module/sources/commands.js
  var scope = globalThis;
  var core = Services.desertfox_browser_module;
  if (typeof core === "object" && core !== null) {
    if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
      try {
        core.adopt(Components.stack.filename.split(" -> ").pop());
      } catch (error) {
        Components.utils.reportError(`DesertFox browser module: the commands feature failed to load: ${error}`);
      }
    } else if (typeof core.take_keys !== "function" || typeof core.run_command !== "function" || typeof core.may_act !== "function") {
      core.log_once("the core cannot hand keys to a feature, so the commands feature stays off");
    } else {
      define(core);
    }
  }
  function define(core2) {
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
    const IGNORE_TOGGLE_KEY = "<S-Escape>";
    const ADDRESS_BAR_KEY = ":";
    const OMNIBOX_PREFIX = "df ";
    const MAX_NATIVE_REPEAT = 100;
    const LINE_HOLD_MS = 1500;
    let walks = /* @__PURE__ */ new WeakMap();
    let mode_walks = /* @__PURE__ */ new WeakMap();
    const tree_texts = /* @__PURE__ */ new WeakMap();
    const ignored = /* @__PURE__ */ new WeakMap();
    const inserted = /* @__PURE__ */ new WeakMap();
    const pass_armed = /* @__PURE__ */ new WeakMap();
    let paste_armed = /* @__PURE__ */ new WeakMap();
    const MODE_ATTRIBUTE = "desertfox-module-mode";
    const MODE_DOCUMENT_ATTRIBUTE = "desertfox-module-document";
    const holds = /* @__PURE__ */ new Map();
    const cancelled_holds = /* @__PURE__ */ new WeakMap();
    const is_set = (flags, browser2) => flags.get(browser2) === browser2.innerWindowID;
    const is_ignored = (browser2) => is_set(ignored, browser2);
    const is_inserted = (browser2) => is_set(inserted, browser2);
    const is_pass_armed = (browser2) => is_set(pass_armed, browser2);
    const is_paste_armed = (browser2) => is_set(paste_armed, browser2);
    const marked_browsers = /* @__PURE__ */ new Set();
    function show_mode(browser2) {
      const shown = is_inserted(browser2) ? "insert" : is_ignored(browser2) ? "ignore" : is_pass_armed(browser2) ? "pass" : void 0;
      if (shown === void 0) {
        browser2.removeAttribute(MODE_ATTRIBUTE);
        browser2.removeAttribute(MODE_DOCUMENT_ATTRIBUTE);
        marked_browsers.delete(browser2);
      } else {
        for (const each of marked_browsers) if (each.isConnected === false) marked_browsers.delete(each);
        marked_browsers.add(browser2);
        browser2.setAttribute(MODE_ATTRIBUTE, shown);
        browser2.setAttribute(MODE_DOCUMENT_ATTRIBUTE, String(browser2.innerWindowID));
      }
    }
    core2.on_shut_down(() => {
      for (const browser2 of marked_browsers) {
        browser2.removeAttribute(MODE_ATTRIBUTE);
        browser2.removeAttribute(MODE_DOCUMENT_ATTRIBUTE);
      }
      marked_browsers.clear();
    });
    function set_flag(flags, browser2, on) {
      if (on) flags.set(browser2, browser2.innerWindowID);
      else flags.delete(browser2);
      show_mode(browser2);
    }
    function enter_mode(win, browser2, flags) {
      reset_walk(win);
      for (const each of [ignored, inserted, pass_armed]) each.delete(browser2);
      set_flag(flags, browser2, true);
    }
    const NOTICE_LEAF = "notice";
    const noticed = /* @__PURE__ */ new WeakMap();
    const hint_notice_of = (browser2, win) => core2.locked_page_rule?.()?.hint_notice(browser2, win);
    const PAGE_HINT_LEAF = "page_hint";
    const PAGE_HINTS = "page_hints";
    function with_hint_leaves(tree, leaf) {
      for (const path of Array.isArray(tree.hint_keys) ? tree.hint_keys : []) {
        const tokens = path.split(" ");
        let node = tree;
        for (const [index, token] of tokens.entries()) {
          const child = Object.hasOwn(node.children, token) ? node.children[token] : void 0;
          const last = index === tokens.length - 1;
          if (child === void 0) {
            const added = last ? leaf : { children: {} };
            Object.defineProperty(node.children, token, { value: added, enumerable: true, writable: true, configurable: true });
            node = added;
          } else if (!last && typeof child === "object" && "children" in child) node = child;
          else break;
        }
      }
      return tree;
    }
    function end_hold(win) {
      const hold = holds.get(win);
      if (!hold) return;
      hold.stop();
      for (const [each, held] of [...holds]) if (held === hold) holds.delete(each);
    }
    function cancel_line(win, hold) {
      end_hold(win);
      cancelled_holds.set(win, [...cancelled_holds.get(win) ?? [], hold]);
    }
    function take_cancelled_line(win) {
      const browser2 = win.gBrowser?.selectedBrowser;
      const [cancelled, ...later] = (cancelled_holds.get(win) ?? []).filter((hold) => hold.ends_at > Date.now() && hold.browser === browser2);
      cancelled_holds.set(win, later);
      return cancelled !== void 0;
    }
    function settle_hold(win, hold) {
      if (holds.get(win) === hold) end_hold(win);
      cancelled_holds.set(win, (cancelled_holds.get(win) ?? []).filter((each) => each !== hold));
    }
    function end_unclaimed_hold(win) {
      if (!holds.get(win)?.claimed) end_hold(win);
    }
    function start_hold(win, browser2, before) {
      end_hold(win);
      const end = () => end_hold(win);
      const ends_at = before?.ends_at ?? Date.now() + LINE_HOLD_MS;
      const timer = win.setTimeout(end, Math.max(0, ends_at - Date.now()));
      const tabs = win.gBrowser?.tabContainer;
      tabs?.addEventListener("TabSelect", end);
      win.addEventListener("deactivate", end);
      const hold = {
        browser: browser2,
        inner: browser2?.innerWindowID,
        tokens: before?.tokens ?? [],
        ends_at,
        claimed: false,
        stop: () => {
          win.clearTimeout(timer);
          tabs?.removeEventListener("TabSelect", end);
          win.removeEventListener("deactivate", end);
        }
      };
      holds.set(win, hold);
      return hold;
    }
    const SHIFTED_TEXT_KEYS = { "<S-Space>": "<Space>", "<S-Backspace>": "<Backspace>" };
    function hold_key(hold, event) {
      const typed = event_to_token(event);
      const token = Object.hasOwn(SHIFTED_TEXT_KEYS, typed) ? SHIFTED_TEXT_KEYS[typed] : typed;
      if (hold.tokens.length < MAX_LINE_KEYS && is_key_token(token)) hold.tokens.push(token);
    }
    function take_line_keys(win) {
      const hold = holds.get(win);
      if (!hold) return [];
      hold.taken = true;
      end_hold(win);
      return hold.tokens;
    }
    function take_line_text(win) {
      cancelled_holds.delete(win);
      const text = [];
      for (const token of take_line_keys(win)) {
        if (token === "<Backspace>") text.pop();
        else if (text.length < MAX_HELD_KEY_CHARS && (token === "<Space>" || [...token].length === 1)) text.push(token === "<Space>" ? " " : token);
      }
      return text.join("");
    }
    function claim_line_keys(win, { from, on_escape, keeps } = {}) {
      const before = holds.get(win) ?? holds.get(from);
      if (before) {
        end_hold(holds.get(win) === before ? win : from);
        before.taken = true;
      }
      const hold = Object.assign(start_hold(win, win.gBrowser?.selectedBrowser, before), { claimed: true, on_escape, keeps });
      if (from !== void 0) holds.set(from, hold);
      const is_on = () => holds.get(win) === hold;
      return { take: () => is_on() ? take_line_keys(win) : [], end: () => settle_hold(win, hold) };
    }
    function line_key(win, event) {
      const hold = holds.get(win);
      if (!hold?.claimed) return false;
      const is_ours = hold.keeps?.(event) !== false;
      if (is_ours && event.key !== "Escape") {
        hold_key(hold, event);
        return true;
      }
      if (is_ours && !hold.on_escape) cancel_line(win, hold);
      else end_hold(win);
      if (is_ours) hold.on_escape?.();
      return is_ours;
    }
    function tree_text(tree) {
      let text = tree_texts.get(tree);
      if (text === void 0) {
        const checked = validate_scope_tree(tree);
        text = checked.ok ? JSON.stringify(checked.value) : "";
        if (!checked.ok) core2.log_once(`the key tree was refused: ${checked.problem}`);
        tree_texts.set(tree, text);
      }
      return text;
    }
    function new_walk(win, browser2, text, notice, more_hint_keys) {
      const parsed = JSON.parse(text);
      if (Array.isArray(more_hint_keys)) parsed.hint_keys = [...Array.isArray(parsed.hint_keys) ? parsed.hint_keys : [], ...more_hint_keys.filter((path) => typeof path === "string" && path !== "")];
      const tree = notice === void 0 ? parsed : with_hint_leaves(parsed, notice === PAGE_HINTS ? PAGE_HINT_LEAF : NOTICE_LEAF);
      const line_keys = new Set(Array.isArray(tree.line_keys) ? tree.line_keys : []);
      const find_keys = new Set(Array.isArray(tree.find_keys) ? tree.find_keys : []);
      const fresh = { text, notice, browser: browser2, inner: browser2.innerWindowID, matcher: create_matcher(matcher_keymap_of(tree)), line_keys, find_keys, sends_register: tree.register_keys === true, records_keys: tree.records_keys === true, records_private_keys: tree.records_private_keys === true, pending: void 0, typed: [], held: false, once: false };
      walks.set(win, fresh);
      return fresh;
    }
    function walk_for(win, browser2, text, notice) {
      const walk = walks.get(win);
      if (!walk?.once && walk?.text === text && walk.notice === notice && walk.browser === browser2 && walk.inner === browser2.innerWindowID) return walk;
      return new_walk(win, browser2, text, notice);
    }
    const REGISTER_PREFIX = '"';
    const CAPTURE_KEYS = { "mark.add": MARK_ADD_KEY, "mark.jump": MARK_JUMP_KEY };
    const captures = ({ native, capture }, typed) => capture === void 0 || Object.hasOwn(CAPTURE_KEYS, native) && CAPTURE_KEYS[native].test(typed);
    function run_native(leaf, result, context, typed, run = core2.run_command) {
      if (!captures(leaf, typed)) return true;
      const { native, args, times } = native_call(leaf, result.count, typed);
      for (let time = 0; time < times; time++) {
        if (!run(native, args, { window: context.window, browser: context.browser, tab: context.tab, repeat: context.event.repeat })) return false;
      }
      return true;
    }
    function native_call({ native, count_rule, capture, args: leaf_args }, count, typed) {
      const args = capture === void 0 ? leaf_args : { ...leaf_args, [capture]: typed };
      const counted = count !== void 0 && typeof count_rule === "object" ? { ...args, [count_rule.param]: count } : args;
      return { native, args: counted, times: count !== void 0 && count_rule === "repeat" ? Math.min(count, MAX_NATIVE_REPEAT) : 1 };
    }
    function forward(result, path, walk, win, on_reply, repeat) {
      const keys = path.join(" ");
      const register_tokens = result.register_keys_ === void 0 ? [] : [REGISTER_PREFIX, ...result.register_keys_.slice(REGISTER_PREFIX.length)];
      let hold;
      const on_line_reply = (reply) => {
        if (hold) settle_hold(win, hold);
        on_reply?.(reply);
      };
      const opens_line = walk.line_keys.has(keys);
      const sent = core2.send("run", { keys: [...register_tokens, ...path].join(" "), count: result.count ?? 0, ...repeat && { repeat: 1 } }, opens_line ? on_line_reply : on_reply);
      if (!sent.ok) core2.log_once(`a key was not sent to DesertFox: ${sent.problem}`);
      else if (opens_line) hold = start_hold(win, walk.browser);
      return sent.ok;
    }
    function start_page_hints(result, path, context) {
      core2.page_hints?.()?.start({ window: context.window, browser: context.browser, event: context.event, keys: path.join(" "), count: result.count ?? 0 });
      return true;
    }
    function notice_once(path, browser2) {
      if (noticed.get(browser2) === browser2.innerWindowID) return true;
      const sent = core2.send("run", { keys: path.join(" "), count: 0 });
      if (sent.ok) noticed.set(browser2, browser2.innerWindowID);
      else core2.log_once(`a hint key was not sent to DesertFox: ${sent.problem}`);
      return true;
    }
    const insert_row_of = (context, token) => context.insert_keys === void 0 ? token === "<Escape>" ? "mode.escape" : void 0 : context.insert_keys.get(token);
    const REGISTER_NAME = /^[A-Za-z"*+_/]$/;
    const MAX_REGISTER_CHARS = 2e3;
    const PASTE_MESSAGE = "desertfox-browser-module:paste";
    const PASTE_ARM_MESSAGE = "desertfox-browser-module:paste-arm";
    function paste_register(context, token) {
      const { window: win, browser: browser2 } = context;
      paste_armed.delete(browser2);
      if (!REGISTER_NAME.test(token)) return true;
      const inner = browser2.innerWindowID;
      const tab_id = selected_tab_id(win);
      const sent = core2.send("register.read", { tab_id, name: token }, (reply) => {
        if (!reply.ok || typeof reply.value !== "string" || [...reply.value].length > MAX_REGISTER_CHARS) return;
        try {
          if (browser2.innerWindowID !== inner || selected_tab_id(win) !== tab_id) return;
          browser2.messageManager.sendAsyncMessage(PASTE_MESSAGE, { inner, text: reply.value });
        } catch (_) {
        }
      });
      if (!sent.ok) core2.log_once(`a register was not asked for: ${sent.problem}`);
      return true;
    }
    const HELD_ARM_MESSAGE = "desertfox-browser-module:held-arm";
    const HELD_TYPE_MESSAGE = "desertfox-browser-module:held-type";
    const insert_holds = /* @__PURE__ */ new Map();
    const typed_text_of = (event) => event.ctrlKey || event.altKey || event.metaKey || [...event.key].length !== 1 ? "" : event.key;
    function drop_held(win) {
      const hold = insert_holds.get(win);
      if (!hold) return void 0;
      insert_holds.delete(win);
      hold.stop();
      return hold;
    }
    const in_process_document = (browser2) => browser2.isRemoteBrowser ? null : browser2.contentDocument;
    function type_held(hold, then = "") {
      const text = hold.texts.join("");
      const { win, browser: browser2 } = hold;
      if (text === "" && then === "" || win.closed || win.gBrowser.selectedBrowser !== browser2 || browser2.innerWindowID !== hold.inner || !core2.may_act(win)) return;
      try {
        const doc = in_process_document(browser2);
        if (!doc) return void browser2.messageManager.sendAsyncMessage(HELD_TYPE_MESSAGE, { inner: hold.inner, text, ...then !== "" && { then } });
        const field = core2.deep_active(doc);
        if (field && field === hold.field && !field.readOnly && !field.disabled) doc.execCommand("insertText", false, text.replace(/[\p{Cc}\p{Cf}]/gu, ""));
      } catch (_) {
      }
    }
    function flush_held(win) {
      const hold = drop_held(win);
      if (hold) type_held(hold);
    }
    function hold_keys(context, token, ms) {
      const { window: win, browser: browser2, event } = context;
      let hold = insert_holds.get(win);
      if (!hold) {
        const end = () => drop_held(win);
        hold = { win, browser: browser2, inner: browser2.innerWindowID, field: event.originalTarget, tokens: [], texts: [], timer: void 0 };
        hold.stop = () => {
          win.clearTimeout(hold.timer);
          win.gBrowser.tabContainer.removeEventListener("TabSelect", end);
          win.removeEventListener("deactivate", end);
        };
        win.gBrowser.tabContainer.addEventListener("TabSelect", end);
        win.addEventListener("deactivate", end);
        insert_holds.set(win, hold);
        try {
          browser2.messageManager.sendAsyncMessage(HELD_ARM_MESSAGE, { inner: hold.inner });
        } catch (_) {
        }
      }
      if (token !== void 0) {
        hold.tokens.push(token);
        hold.texts.push(typed_text_of(event));
      }
      win.clearTimeout(hold.timer);
      if (ms !== void 0 && hold.tokens.length > 0) {
        const mine = hold;
        hold.timer = win.setTimeout(() => insert_holds.get(win) === mine && flush_held(win), ms);
      }
    }
    const is_path_start = (seqs, path) => seqs.some((row) => row.keys.length > path.length && path.every((key, index) => row.keys[index] === key));
    const sequence_ending = (seqs, path) => seqs.find((row) => row.keys.length === path.length && row.keys.every((key, index) => key === path[index]));
    function insert_sequence_key(context, token) {
      const { window: win, browser: browser2 } = context;
      const seqs = context.insert_seqs;
      let hold = insert_holds.get(win);
      if (hold && (hold.browser !== browser2 || hold.inner !== browser2.innerWindowID || hold.field !== context.event.originalTarget)) {
        drop_held(win);
        hold = void 0;
      }
      if (!seqs?.length) {
        drop_held(win);
        return void 0;
      }
      if (hold && token === "<Backspace>") {
        hold.tokens.pop();
        hold.texts.pop();
        if (hold.tokens.length === 0) drop_held(win);
        else hold_keys(context, void 0, context.insert_timeout_ms);
        return true;
      }
      const path = [...hold?.tokens ?? [], token];
      const ended = sequence_ending(seqs, path);
      if (ended) {
        const kept = drop_held(win);
        if (run_insert_id(context, ended.id)) return true;
        if (kept) type_held(kept);
        return false;
      }
      if (is_path_start(seqs, path)) {
        hold_keys(context, token, context.insert_timeout_ms);
        return true;
      }
      if (!hold) return void 0;
      const broken = drop_held(win);
      const text = typed_text_of(context.event);
      if (text !== "" && !in_process_document(browser2) && !is_path_start(seqs, [token]) && insert_row_of(context, token) === void 0) {
        type_held(broken, text);
        return true;
      }
      type_held(broken);
      if (is_path_start(seqs, [token])) {
        hold_keys(context, token, context.insert_timeout_ms);
        return true;
      }
      return void 0;
    }
    function reset_walk(win) {
      reset_normal_walk(win);
      drop_held(win);
    }
    function reset_normal_walk(win) {
      walks.delete(win);
      end_unclaimed_hold(win);
    }
    function insert_key(context, token) {
      const row = insert_row_of(context, token);
      if (row === void 0 && token === "<Escape>") {
        set_flag(inserted, context.browser, false);
        return false;
      }
      return row !== void 0 && run_insert_id(context, row);
    }
    function run_insert_id(context, id) {
      if (id === "mode.escape") {
        if (!is_inserted(context.browser)) return core2.blur_field(context);
        set_flag(inserted, context.browser, false);
        if (context.in_field) core2.blur_field(context);
        reset_walk(context.window);
        return true;
      }
      if (id === "help.whichkey") return show_which_key(context);
      return id === "page.send_key" && core2.send_escape(context);
    }
    function mode_key(context, token) {
      const { browser: browser2 } = context;
      if (is_pass_armed(browser2)) {
        set_flag(pass_armed, browser2, false);
        return false;
      }
      if (is_inserted(browser2)) return insert_key(context, token);
      if (!is_ignored(browser2)) return void 0;
      if (token !== IGNORE_TOGGLE_KEY) return false;
      set_flag(ignored, browser2, false);
      return true;
    }
    function line_hold_key(win, browser2, event) {
      const hold = holds.get(win);
      if (!hold) return void 0;
      if (hold.browser === browser2 && hold.inner !== browser2.innerWindowID) {
        end_hold(win);
        return void 0;
      }
      if (hold.browser === browser2 && event.key !== "Escape") {
        hold_key(hold, event);
        return true;
      }
      if (event.key === "Escape") {
        cancel_line(win, hold);
        return true;
      }
      end_hold(win);
      return void 0;
    }
    function show_which_key(context) {
      return core2.show_root_list(context.window) === true;
    }
    function take_key(context) {
      const { window: win, browser: browser2, event, tree } = context;
      const token = event_to_token(event);
      if (token === null) return void 0;
      if (token === "<Escape>" && stop_replay(win, browser2, event)) return true;
      paste_armed.delete(browser2);
      drop_held(win);
      const held = line_hold_key(win, browser2, event);
      if (held !== void 0) return held;
      if (is_pass_armed(browser2)) {
        end_once(win);
        set_flag(pass_armed, browser2, false);
        walks.delete(win);
        return false;
      }
      const once = once_key(context, token);
      if (once !== void 0) return once;
      if (is_inserted(browser2)) return insert_key(context, token);
      if (is_ignored(browser2)) {
        if (token !== IGNORE_TOGGLE_KEY) return false;
        set_flag(ignored, browser2, false);
        return true;
      }
      const text = tree === void 0 ? "" : tree_text(tree);
      const walk = text === "" ? void 0 : walk_for(win, browser2, text, hint_notice_of(browser2, win));
      if (hold_for_replay(context, walk, token)) return true;
      if (!walk && context.row_runs) return void 0;
      const idle = walk === void 0 || walk.pending === void 0;
      if (idle && token === IGNORE_TOGGLE_KEY && !walk?.matcher.binds_after_("normal", [], token)) {
        set_flag(ignored, browser2, true);
        return true;
      }
      if (idle && token === ADDRESS_BAR_KEY && !walk?.matcher.binds_after_("normal", [], token)) return open_address_bar(win, OMNIBOX_PREFIX).ok;
      if (!walk) return void 0;
      if (event.repeat && walk.held && token === "<Space>") return true;
      const { result, path } = advance(walk, token);
      if (result.kind_ === "pending") return true;
      if (result.kind_ === "no_match") return result.ended_ === true;
      if (result.kind_ !== "match") return false;
      return run_leaf(result, path, walk, context, token);
    }
    function advance(walk, token) {
      const result = walk.matcher.feed("normal", token);
      const path = result.kind_ !== "match" ? [] : result.held_ !== void 0 ? [...walk.typed, token] : result.keys.slice(String(result.count ?? "").length + (result.register_keys_?.length ?? 0));
      walk.pending = void 0;
      walk.held = result.held_ !== void 0;
      walk.typed = (result.kind_ === "pending" ? result.typed_ : result.held_) ?? [];
      if (result.kind_ === "pending" || result.kind_ === "match" && walk.held) walk.pending = { keys: [...walk.typed], ...result.count !== void 0 && { count: result.count }, ...walk.held && { held: true } };
      return { result, path };
    }
    const FORWARDED_COUNT_KEYS = /* @__PURE__ */ new Set(["tab.next", "tab.prev"]);
    const forwards_count = (leaf, result, walk) => typeof leaf === "object" && leaf !== null && FORWARDED_COUNT_KEYS.has(leaf.native) && result.count > 1 && result.register_keys_ === void 0 && walk.caller?.run_native === void 0;
    function run_leaf(result, path, walk, context, token, on_reply) {
      const leaf = result.leaf.scope;
      if (forwards_count(leaf, result, walk)) return forward(result, path, walk, context.window, on_reply, context.event.repeat === true);
      if (leaf === "forward") {
        if (walk.caller?.forward?.(path.join(" "), result.count ?? 0, result.register_keys_ !== void 0) === true) return true;
        if (walk.find_keys.has(path.join(" ")) && PrivateBrowsingUtils.isWindowPrivate(context.window)) return false;
        if (result.register_keys_ !== void 0 && !walk.sends_register) return true;
        return forward(result, path, walk, context.window, on_reply, context.event.repeat === true);
      }
      if (result.register_keys_ !== void 0 && (leaf === NOTICE_LEAF || leaf === PAGE_HINT_LEAF)) return true;
      if (leaf === NOTICE_LEAF) return notice_once(path, context.browser);
      if (leaf === PAGE_HINT_LEAF && walk.caller?.hint_start) {
        walk.caller.hint_start(path.join(" "), result.count ?? 0, context.event);
        return true;
      }
      if (leaf === PAGE_HINT_LEAF) return start_page_hints(result, path, context);
      const records = walk.caller?.run_native === void 0 && (PrivateBrowsingUtils.isWindowPrivate(context.window) ? walk.records_private_keys : walk.records_keys);
      const tab_id = records ? typed_on_tab(context.window) : void 0;
      const ran = run_native(leaf, result, context, token, walk.caller?.run_native);
      if (ran && tab_id !== void 0 && captures(leaf, token)) report_step(result, path, context, tab_id);
      return ran;
    }
    const recorded_tab_id = (tab) => {
      try {
        return tab_id_of(tab);
      } catch (error) {
        core2.log_once(`a key was not recorded in the macro: ${error}`);
        return void 0;
      }
    };
    const typed_on_tab = (win) => recorded_tab_id(win.gBrowser.selectedTab);
    const MACRO_STEPS_PER_SECOND = 20;
    let macro_window = { at: 0, sent: 0 };
    function take_macro_slot() {
      const now = Date.now();
      if (now - macro_window.at >= 1e3) macro_window = { at: now, sent: 0 };
      if (macro_window.sent >= MACRO_STEPS_PER_SECOND) return false;
      macro_window.sent += 1;
      return true;
    }
    function report_step(result, path, context, tab_id) {
      if (context.event.repeat || result.register_keys_ !== void 0 || !take_macro_slot()) return;
      const sent = core2.send("macro.step", { keys: path.join(" "), count: result.count ?? 0, tab_id });
      if (!sent.ok) core2.log_once(`a key was not recorded in the macro: ${sent.problem}`);
    }
    function report_mode_step(win, browser2, mode, keys, count, event) {
      if (event?.repeat || !MACRO_MODES.includes(mode) || !Array.isArray(keys) || keys.length === 0 || keys.length > MAX_SEQUENCE_KEYS || !keys.every(is_key_token)) return;
      if (!Number.isInteger(count) || count < 0 || count > MAX_COUNT) return;
      const tree = core2.walk_tree(win);
      if ((PrivateBrowsingUtils.isWindowPrivate(win) ? tree?.records_private_keys : tree?.records_keys) !== true) return;
      const tab_id = recorded_tab_id(win.gBrowser.getTabForBrowser(browser2));
      if (tab_id === void 0 || !take_macro_slot()) return;
      const sent = core2.send("macro.mode_step", { mode, keys: keys.join(" "), count, tab_id });
      if (!sent.ok) core2.log_once(`a mode key was not recorded in the macro: ${sent.problem}`);
    }
    core2.share_macro_report?.(report_mode_step);
    function once_walk({ window: win, browser: browser2, tree }, { group, on_reply, on_line_taken, hint_leaves, return_focus_to, run_native: native_runner, forward: forward_hook, hint_start, hint_paths, modes } = {}) {
      const text = tree === void 0 ? "" : tree_text(tree);
      if (text === "") return void 0;
      reset_walk(win);
      const caller_hints = typeof hint_start === "function";
      const walk = new_walk(win, browser2, text, caller_hints ? PAGE_HINTS : hint_leaves === true ? hint_notice_of(browser2, win) : void 0, caller_hints ? hint_paths : void 0);
      walk.once = true;
      walk.caller = {
        ...typeof native_runner === "function" && { run_native: native_runner },
        ...typeof forward_hook === "function" && { forward: forward_hook },
        ...caller_hints && { hint_start }
      };
      const binding_tokens = [];
      let line_hold;
      let finished = false;
      let cancelled = false;
      let user_presses = 0;
      let pending_returns = 0;
      const on_user_press = (event) => void (event.isTrusted && user_presses++);
      const watch_presses = () => {
        if (pending_returns++ === 0) win.addEventListener("mousedown", on_user_press, true);
      };
      const unwatch_presses = () => {
        pending_returns = 0;
        win.removeEventListener("mousedown", on_user_press, true);
      };
      const settle_return = () => --pending_returns <= 0 && unwatch_presses();
      const may_return_focus = () => return_focus_to !== void 0 && latest_once_walks.get(win) === handle && !cancelled;
      const return_focus_soon = (presses) => win.setTimeout(() => {
        if (may_return_focus() && presses === user_presses) return_focus(win, return_focus_to, browser2, walk.inner);
        settle_return();
      }, 0);
      const reply_for = (refocus) => {
        const presses = user_presses;
        return (reply) => {
          on_reply?.(reply);
          if (!refocus) return;
          if (may_return_focus()) return_focus_soon(presses);
          else settle_return();
        };
      };
      const still_on_its_page = () => walks.get(win) === walk && win.gBrowser.selectedBrowser === browser2 && browser2.innerWindowID === walk.inner;
      function feed(event) {
        if (line_hold !== void 0) {
          const holding = holds.get(win) === line_hold;
          if (!still_on_its_page() || !holding && !line_hold.taken) return { kind: "ended" };
          if (holding && event.key === "Escape") cancel_line(win, line_hold);
          else if (holding) hold_key(line_hold, event);
          return { kind: "held" };
        }
        const token = event_to_token(event);
        if (token === null) return { kind: "pending" };
        if (!still_on_its_page()) return { kind: "ended" };
        if (event.repeat && walk.held && token === "<Space>") return { kind: "pending" };
        if (modes === true && walk.pending === void 0) {
          const insert_keys = { get: (key) => core2.insert_row?.(win, key) ?? (key === "<Escape>" ? "mode.escape" : void 0) };
          const taken = mode_key({ window: win, browser: browser2, tab: win.gBrowser.getTabForBrowser(browser2), event, in_field: false, insert_keys }, token);
          if (taken !== void 0) return { kind: "mode", taken: taken === true };
        }
        const { result, path } = advance(walk, token);
        if (result.kind_ !== "pending" || result.typed_.length > 0) binding_tokens.push(token);
        if (result.kind_ === "pending") return { kind: "pending" };
        if (result.kind_ !== "match") return result.ended_ === true ? { kind: "ended" } : { kind: "none", keys: binding_tokens.join(" ") };
        const context = { window: win, browser: browser2, tab: win.gBrowser.getTabForBrowser(browser2), event };
        const keys = path.join(" ");
        const forward2 = result.leaf.scope === "forward" || forwards_count(result.leaf.scope, result, walk);
        const refocus = forward2 && !walk.line_keys.has(keys) && !core2.focus_keys(win).includes(keys);
        const returns = return_focus_to !== void 0 && (refocus || !forward2);
        if (returns) watch_presses();
        if (!run_leaf(result, path, walk, context, token, reply_for(refocus))) {
          if (returns) settle_return();
          return { kind: "ended" };
        }
        if (forward2 && walk.line_keys.has(keys) && holds.get(win)?.browser === browser2) {
          line_hold = holds.get(win);
          line_hold.on_taken = on_line_taken;
          finished = true;
          return { kind: "line", keys };
        }
        finished = !walk.held;
        if (!forward2 && return_focus_to !== void 0) return_focus_soon(user_presses);
        return { kind: "ran", keys, held: walk.held, forward: forward2 };
      }
      const end = () => {
        if (!finished) {
          cancelled = true;
          unwatch_presses();
        }
        if (walks.get(win) === walk) walks.delete(win);
      };
      const handle = { feed, end, stop_watching: unwatch_presses };
      if (group !== void 0) {
        binding_tokens.push(group);
        if (advance(walk, group).result.kind_ !== "pending") {
          end();
          return void 0;
        }
      }
      latest_once_walks.get(win)?.stop_watching();
      latest_once_walks.set(win, handle);
      return handle;
    }
    const latest_once_walks = /* @__PURE__ */ new WeakMap();
    function return_focus(win, element, browser2, inner) {
      if (!element?.isConnected || win.closed || Services.focus?.activeWindow !== win || !core2.may_act(win)) return;
      const in_page = element === browser2 || element.ownerDocument?.defaultView?.browsingContext?.top?.embedderElement === browser2;
      if (in_page && (win.gBrowser.selectedBrowser !== browser2 || browser2.innerWindowID !== inner)) return;
      if (!in_page && win.gBrowser.selectedBrowser !== browser2 && docked_in_tab(win, element, browser2)) return;
      const now = core2.focused_element(win);
      if (now === element || core2.is_field(now) || core2.ime_in_field(win) || typeof element.focus !== "function") return;
      element.focus();
    }
    function docked_in_tab(win, element, browser2) {
      let frame = null;
      let doc = element.ownerDocument;
      for (let depth = 0; doc && depth < 8; depth++) {
        const above = doc.defaultView?.frameElement ?? doc.defaultView?.browsingContext?.embedderElement;
        if (!above) break;
        frame = above;
        doc = above.ownerDocument;
      }
      return frame !== null && win.gBrowser.getBrowserContainer?.(browser2)?.contains(frame) === true;
    }
    const ONCE_IDLE_MS = 3e3;
    const onces = /* @__PURE__ */ new Map();
    function end_once(win) {
      const once = onces.get(win);
      if (!once) return;
      onces.delete(win);
      once.stop();
      once.walk.end();
    }
    function once_timer(win, once) {
      win.clearTimeout(once.timer);
      once.timer = win.setTimeout(() => onces.get(win) === once && end_once(win), ONCE_IDLE_MS);
    }
    function arm_once(context, token) {
      const { window: win, browser: browser2, event } = context;
      if (!event.isTrusted || event.repeat || typeof core2.key_walk !== "function" || typeof core2.normal_once_keys !== "function") return false;
      const chords = core2.normal_once_keys(win);
      if (!chords.includes(token) || core2.keys_held_by(win) !== void 0 || win.gBrowser.selectedBrowser !== browser2) return false;
      const once = { browser: browser2, inner: browser2.innerWindowID, chords, in_field: context.in_field };
      once.walk = core2.key_walk(win, { hint_leaves: true, once: true, return_focus_to: core2.focused_element?.(win) });
      if (!once.walk) return false;
      paste_armed.delete(browser2);
      const end = () => onces.get(win) === once && end_once(win);
      win.gBrowser.tabContainer.addEventListener("TabSelect", end);
      win.addEventListener("deactivate", end);
      once.stop = () => {
        win.clearTimeout(once.timer);
        win.gBrowser.tabContainer.removeEventListener("TabSelect", end);
        win.removeEventListener("deactivate", end);
      };
      onces.set(win, once);
      once_timer(win, once);
      return true;
    }
    function chord_spent(event) {
      event.preventDefault();
      return false;
    }
    function once_key(context, token) {
      const { window: win, browser: browser2, event } = context;
      const armed = onces.get(win);
      if (armed && (armed.browser !== browser2 || armed.inner !== browser2.innerWindowID)) end_once(win);
      const once = onces.get(win);
      if (!once) return arm_once(context, token) ? chord_spent(event) : void 0;
      if (once.chords.includes(token)) {
        if (!event.repeat) end_once(win);
        return chord_spent(event);
      }
      if (token === "<Escape>") {
        end_once(win);
        return true;
      }
      const step = once.walk.feed(event);
      if (step.kind === "pending") {
        once_timer(win, once);
        return true;
      }
      if (step.kind === "ran") {
        if (step.held) once_timer(win, once);
        else end_once(win);
        return true;
      }
      end_once(win);
      if (step.kind === "none" && !once.in_field && !context.in_field) {
        const refused = core2.send("run", { keys: step.keys, count: 0 });
        if (!refused.ok) core2.log_once(`a key was not sent to DesertFox: ${refused.problem}`);
      }
      return true;
    }
    function field_key(context) {
      const { window: win, browser: browser2, event } = context;
      const token = event_to_token(event);
      if (token === null) return void 0;
      if (token === "<Escape>") stop_replay(win, browser2, event);
      if (core2.keys_held_by(win) !== void 0) {
        reset_walk(win);
        end_once(win);
        return false;
      }
      const held = line_hold_key(win, browser2, event);
      if (held !== void 0) return held;
      if (is_pass_armed(browser2)) {
        reset_walk(win);
        end_once(win);
        set_flag(pass_armed, browser2, false);
        return false;
      }
      const once = once_key(context, token);
      if (once !== void 0) return once;
      reset_normal_walk(win);
      if (is_ignored(browser2)) {
        drop_held(win);
        if (token !== IGNORE_TOGGLE_KEY) return false;
        set_flag(ignored, browser2, false);
        return true;
      }
      if (is_paste_armed(browser2)) {
        drop_held(win);
        return paste_register(context, token);
      }
      const sequenced = insert_sequence_key(context, token);
      if (sequenced !== void 0) return sequenced;
      if (insert_row_of(context, token) === "register.paste") {
        paste_armed.set(browser2, browser2.innerWindowID);
        try {
          browser2.messageManager.sendAsyncMessage(PASTE_ARM_MESSAGE, { inner: browser2.innerWindowID });
        } catch (_) {
        }
        return true;
      }
      if (is_inserted(browser2)) return insert_key(context, token);
      const row = insert_row_of(context, token);
      return row !== void 0 && run_insert_id(context, row);
    }
    function pending_in(win) {
      const walk = walks.get(win);
      const browser2 = win?.gBrowser?.selectedBrowser;
      if (!walk?.pending || walk.browser !== browser2 || walk.inner !== browser2.innerWindowID) return void 0;
      return { keys: [...walk.pending.keys], ...walk.pending.count !== void 0 && { count: walk.pending.count }, ...walk.pending.held && { held: true } };
    }
    function open_address_bar(win, text) {
      const bar = win?.gURLBar;
      if (!bar || typeof bar.focus !== "function") return { ok: false, error: "This Firefox has no address bar to open" };
      bar.focus();
      bar.value = (text + take_line_text(win)).replace(/[\p{Cc}\p{Cf}]/gu, "");
      return { ok: true };
    }
    function focused_window() {
      const win = Services.focus?.activeWindow;
      if (!win || win.closed || win.document?.documentElement?.getAttribute("windowtype") !== "navigator:browser" || !core2.may_act(win)) return void 0;
      return win;
    }
    const tab_id_of = (tab) => ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs").ExtensionParent.apiManager.global.tabTracker.getId(tab);
    const selected_tab_id = (win) => tab_id_of(win.gBrowser.selectedTab);
    core2.define_command("page.stop", { args: {}, run: ({ browser: browser2 }) => browser2.stop() });
    core2.define_command("mode.insert", { args: {}, run: ({ window: window2, browser: browser2 }) => enter_mode(window2, browser2, inserted) });
    core2.define_command("mode.pass_next", { args: {}, run: ({ window: window2, browser: browser2 }) => enter_mode(window2, browser2, pass_armed) });
    core2.define_command("mode.set", { args: { mode: { type: "enum", values: ["ignore", "insert"] } }, run: ({ window: window2, browser: browser2, args }) => enter_mode(window2, browser2, args.mode === "insert" ? inserted : ignored) });
    const LINE_PANEL_ID = "desertfox-cmdline-panel";
    const LINE_PANEL_WAIT_MS = 1e3;
    function line_panel_closed(win) {
      return new Promise((resolve) => {
        const panel = win.document.getElementById(LINE_PANEL_ID);
        if (!panel || panel.state === "closed") return resolve();
        const done = () => {
          panel.removeEventListener("popuphidden", done);
          win.clearTimeout(timer);
          resolve();
        };
        const timer = win.setTimeout(done, LINE_PANEL_WAIT_MS);
        panel.addEventListener("popuphidden", done);
      });
    }
    core2.register_kind("mode.start", async ({ tab_id, mode }) => {
      const entry = START_MODE_ENTRIES[mode];
      const asked = shown_tab(tab_id);
      if (!asked.ok) return asked;
      const { win, tab } = asked;
      await line_panel_closed(win);
      const shown = shown_tab(tab_id);
      if (!shown.ok || shown.win !== win || Services.focus.activeWindow !== win) return { ok: false, error: "The tab is no longer selected" };
      const browser2 = tab.linkedBrowser;
      const visual = entry.native !== "mode.set";
      const page = browser2.currentURI?.scheme === "about" ? browser2.contentWindow?.document : void 0;
      if (visual && !page) return { ok: false, error: "Caret and visual mode do not run on this page" };
      browser2.focus();
      if (visual) {
        const field = core2.deep_active(page);
        if (core2.is_field(field)) field.blur();
      }
      if (core2.run_command(entry.native, entry.args, { window: win, browser: browser2, tab, repeat: false, instant: true }) === false) return { ok: false, error: "That mode does not start here" };
      return visual && core2.mode_owner(win) === void 0 ? { ok: false, error: "The mode did not start on this page" } : { ok: true };
    });
    core2.register_kind("held_keys.take", () => {
      const win = focused_window();
      if (!win) return { ok: true, value: "" };
      const hold = holds.get(win);
      const typed = take_line_text(win);
      hold?.on_taken?.();
      return { ok: true, value: typed };
    });
    core2.register_kind("address_bar.open", ({ text, tab_id }) => {
      const win = focused_window();
      if (!win) return { ok: false, error: "No Firefox window has the focus" };
      if (tab_id !== void 0 && selected_tab_id(win) !== tab_id) return { ok: false, error: "The tab that asked is no longer selected" };
      return open_address_bar(win, OMNIBOX_PREFIX + text);
    });
    core2.register_kind("macro.replay_step", async ({ tab_id, keys, count }) => {
      const shown = shown_tab(tab_id);
      if (!shown.ok) return shown;
      const { win, tab } = shown;
      const tree = core2.walk_tree(win);
      const text = tree === void 0 ? "" : tree_text(tree);
      const tokens = keys.split(" ");
      if (text === "" || tokens.length > MAX_SEQUENCE_KEYS || count < 0 || count > MAX_COUNT) return { ok: false, error: "The keys do not run here" };
      const matcher = create_matcher(matcher_keymap_of(JSON.parse(text)));
      for (const [index, token] of tokens.entries()) {
        const result = matcher.feed("normal", token);
        const last = index === tokens.length - 1;
        if (!last && result.kind_ === "pending" && result.count === void 0 && result.held_ === void 0) continue;
        const leaf = result.kind_ === "match" ? result.leaf.scope : void 0;
        const native = last && result.count === void 0 && result.held_ === void 0 && result.keys?.length === tokens.length && typeof leaf === "object" && leaf !== null && typeof leaf.native === "string";
        if (!native || !captures(leaf, token)) break;
        const call = native_call(leaf, count === 0 ? void 0 : count, token);
        for (let time = 0; time < call.times; time++) {
          const ran = core2.run_command(call.native, call.args, { window: win, browser: tab.linkedBrowser, tab, repeat: false, instant: true });
          const settled = typeof ran?.then === "function" ? await ran : ran;
          if (settled === false) return { ok: false, error: "The step did not run" };
          if (settled?.ok === false) return { ok: false, error: typeof settled.error === "string" ? settled.error : "The step did not run" };
        }
        return { ok: true };
      }
      return { ok: false, error: "The keys do not run here" };
    });
    const MAX_MODE_REPLAY_ROWS = MACRO_MODES.length;
    function replay_rows_of(text) {
      const lines = text.split("\n");
      if (lines.length > MAX_MODE_REPLAY_ROWS) return void 0;
      const rows = /* @__PURE__ */ new Map();
      for (const line of lines) {
        const colon = line.indexOf(":");
        const mode = line.slice(0, colon);
        const keys = line.slice(colon + 1).split(" ");
        if (colon < 0 || !MACRO_MODES.includes(mode) || rows.has(mode) || keys.length > MAX_SEQUENCE_KEYS || !keys.every(is_key_token)) return void 0;
        rows.set(mode, keys);
      }
      return rows;
    }
    const mode_name = (mode) => mode.replace("_", " ");
    if (typeof core2.mode_replays === "function") core2.register_kind("macro.mode_replay_step", async ({ tab_id, rows, count }) => {
      const shown = shown_tab(tab_id);
      if (!shown.ok) return shown;
      const { win, tab } = shown;
      const candidates = replay_rows_of(rows);
      if (!candidates || count < 0 || count > MAX_COUNT) return { ok: false, error: "The keys do not run here" };
      const replays = core2.mode_replays();
      const replayed = [...candidates.keys()].filter((mode) => [...replays.values()].some((replay2) => replay2.modes.includes(mode)));
      if (replayed.length === 0) return { ok: false, error: MODE_REPLAY_NOT_HERE };
      const live = replays.get(core2.mode_owner(win));
      const own = new Map([...candidates].filter(([mode]) => live?.modes.includes(mode)));
      if (own.size === 0) return { ok: false, error: `Not in ${mode_name(replayed[0])} mode` };
      const ran = await live.run({ window: win, browser: tab.linkedBrowser, tab, rows: own, count });
      return ran?.ok === true ? { ok: true } : { ok: false, error: typeof ran?.error === "string" ? ran.error : "The step did not run" };
    });
    const MODULE_STATE_KEY = "desertfox_browser_module_state";
    const MAX_REPLAY_HELD = 64;
    let replay;
    const replay_holds = /* @__PURE__ */ new Map();
    function replay_tab_of(win) {
      if (!replay || replay.finished) return void 0;
      try {
        const tab_id = selected_tab_id(win);
        return replay.tabs.includes(tab_id) ? tab_id : void 0;
      } catch (_) {
        return void 0;
      }
    }
    function stop_replay(win, browser2, event) {
      const tab_id = replay_tab_of(win);
      if (tab_id === void 0) return false;
      replay_holds.delete(browser2);
      if (event.repeat) return true;
      const sent = core2.send("macro.replay_stop", { tab_id });
      if (!sent.ok) core2.log_once(`Escape did not reach the macro replay: ${sent.problem}`);
      return true;
    }
    const kept_event = (event) => ({ key: event.key, code: event.code, keyCode: event.keyCode, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey, repeat: event.repeat, isTrusted: true, target: event.target, originalTarget: event.originalTarget, preventDefault() {
    }, stopPropagation() {
    } });
    function hold_for_replay(context, walk, token) {
      const { window: win, browser: browser2, event } = context;
      const tab_id = replay_tab_of(win);
      if (tab_id === void 0) return false;
      let hold = replay_holds.get(browser2);
      if (hold?.inner !== browser2.innerWindowID) hold = void 0;
      const keys = hold?.keys ?? [];
      const ahead = keys.slice(keys.findLastIndex((held) => held.token === void 0) + 1).map((held) => held.token);
      const waits = token === "<Backspace>" || keys.some((held) => held.token === "<Backspace>") || token === IGNORE_TOGGLE_KEY || token === ADDRESS_BAR_KEY || walk?.matcher.binds_after_("normal", ahead, token) === true;
      if (!waits) {
        if (keys.length > 0 && keys.at(-1).token !== void 0 && keys.length < MAX_REPLAY_HELD) keys.push({ token: void 0 });
        return false;
      }
      if (!hold) {
        hold = { win, inner: browser2.innerWindowID, tab_id, keys: [] };
        replay_holds.set(browser2, hold);
      }
      if (hold.keys.length < MAX_REPLAY_HELD) hold.keys.push({ token, event: kept_event(event), insert_keys: context.insert_keys });
      return true;
    }
    function run_held(browser2, hold) {
      const { win } = hold;
      for (const { token, event, insert_keys } of hold.keys) {
        if (win.closed || win.gBrowser.selectedBrowser !== browser2 || browser2.innerWindowID !== hold.inner || !core2.may_act(win) || core2.keys_held_by(win) !== void 0 || core2.ime_in_field?.(win) === true) return;
        if (token === void 0) walks.delete(win);
        else take_key({ window: win, browser: browser2, tab: win.gBrowser.selectedTab, event, tree: core2.walk_tree(win), row_runs: false, in_field: false, insert_keys });
      }
    }
    function replay_changed(field) {
      replay = field;
      for (const [browser2, hold] of [...replay_holds]) {
        const listed = replay?.tabs.includes(hold.tab_id) === true;
        if (listed && !replay.finished) continue;
        replay_holds.delete(browser2);
        if (listed) run_held(browser2, hold);
      }
    }
    if (typeof core2.watch_session === "function") {
      core2.watch_session([MODULE_STATE_KEY], (_key, state) => replay_changed(state?.enabled === true ? replay_of(state.replay) : void 0));
      core2.on_shut_down(() => replay_changed(void 0));
      core2.set_hello_flag("commands", true);
    }
    function shown_tab(tab_id) {
      let tab = null;
      try {
        tab = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs").ExtensionParent.apiManager.global.tabTracker.getTab(tab_id, null);
      } catch (_) {
        tab = null;
      }
      if (!tab || tab.closing) return { ok: false, error: "The tab is gone" };
      const win = [...Services.wm.getEnumerator("navigator:browser")].find((each) => !!each && !each.closed && each.gBrowser?.getTabForBrowser(tab.linkedBrowser) === tab);
      if (!win || !core2.may_act(win)) return { ok: false, error: "The browser module may not act in this window" };
      if (win.gBrowser.selectedTab !== tab) return { ok: false, error: "The tab is no longer selected" };
      return { ok: true, win, tab };
    }
    const end_every_once = () => {
      for (const win of [...onces.keys()]) end_once(win);
    };
    core2.on_hello?.(end_every_once);
    core2.on_shut_down(end_every_once);
    core2.on_shut_down(() => {
      for (const win of [...insert_holds.keys()]) drop_held(win);
    });
    core2.take_keys({
      key: take_key,
      reset: (win) => {
        if (win) end_once(win);
        else end_every_once();
        if (win) {
          drop_held(win);
          walks.delete(win);
          paste_armed.delete(win.gBrowser?.selectedBrowser);
        } else {
          for (const held_win of [...insert_holds.keys()]) drop_held(held_win);
          walks = /* @__PURE__ */ new WeakMap();
          paste_armed = /* @__PURE__ */ new WeakMap();
          mode_walks = /* @__PURE__ */ new WeakMap();
        }
        if (win) end_unclaimed_hold(win);
        else for (const held_win of [...holds.keys()]) end_hold(held_win);
        if (!win) replay_holds.clear();
      },
      pending: pending_in,
      claim_line_keys,
      take_cancelled_line,
      line_key,
      walk: once_walk,
      ignores: is_ignored,
      passes_next: is_pass_armed,
      holds_line: (win) => holds.has(win),
      replays: (win) => replay_tab_of(win) !== void 0,
      field_key
    });
    const pending_source = (mode) => `keymap:${mode}`;
    function end_mode_walk(win, mode) {
      const walk = mode_walks.get(win);
      if (!walk || mode !== void 0 && walk.mode !== mode) return;
      mode_walks.delete(win);
      core2.set_pending_keys(win, pending_source(walk.mode), void 0);
    }
    function feed_mode(win, mode, event) {
      const token = event_to_token(event);
      if (token === null) return void 0;
      const rows = core2.keymap_mode_rows(win, mode);
      if (!rows) return void end_mode_walk(win);
      const text = JSON.stringify(rows);
      let walk = mode_walks.get(win);
      const lost_panel = walk?.pending === true && core2.module_pending(win)?.source !== pending_source(mode);
      if (walk?.mode !== mode || walk.text !== text || lost_panel) {
        end_mode_walk(win);
        walk = { mode, text, matcher: create_matcher(rows_matcher_keymap_of(mode, rows)), pending: false };
        mode_walks.set(win, walk);
      }
      const result = walk.matcher.feed(mode, token);
      const held_match = result.kind_ === "match" && result.held_?.length > 0;
      walk.pending = result.kind_ === "pending" || held_match;
      if (walk.pending) core2.set_pending_keys(win, pending_source(mode), result.keys, { held: result.held_ !== void 0 });
      else core2.set_pending_keys(win, pending_source(mode), void 0);
      if (result.kind_ === "pending") return { pending: true };
      return result.kind_ === "match" ? { op: result.leaf.op } : void 0;
    }
    core2.share_keymap_modes?.({ feed: feed_mode, reset: end_mode_walk });
  }
})();
