// DesertFox browser module, the which-key feature: the panel of the keys that can follow a half-typed sequence, on pages where no DesertFox page code runs. See docs/design/browser_module.md, "Which-key on locked pages".
// tools/build_browser_module.ts bundles this file with the page panel's own sheet, layout, element tree and timer into browser_module/desertfox-whichkey.js, so both panels look and time alike.
// It runs in each browser window and never adopts into the core's sandbox, so a fault here cannot reach the key path. The core tells it when the half-typed keys change (`watch_pending`), and it reads them with `module_pending`: the walk's keys, or the keys a feature set with `set_pending_keys`, whose `source` picks the panel set.
// The rows come from the state's `which_key` table (src/shared/browser_module_protocol.ts), read as foreign input. It builds DOM with createElement and textContent only, and no text of the state reaches markup or a style rule except as a checked color.
// It writes nothing and sends nothing itself: the half-typed keys never leave the module. At the first key of a sequence it asks for the live workspace rows through desertfox-workspace-rows.js, which it loads into the core's sandbox, and puts them on the rows the table marks with a `slot`.

import { STYLE } from "../../src/shared/whichkey/style.ts";
import { fit_chip, render_panel } from "../../src/shared/whichkey/render.ts";
import { create_which_key_timer } from "../../src/shared/whichkey/timer.ts";

const scope = globalThis;
const core = Services.desertfox_browser_module;
if (typeof scope.gBrowser === "object" && scope.gBrowser !== null && typeof core === "object" && core !== null) {
  if (typeof core.watch_pending !== "function" || typeof core.module_pending !== "function" || typeof core.watch_root_list !== "function" || typeof core.may_act !== "function") {
    core.log_once?.("the core cannot tell a feature the half-typed keys, so the which-key panel stays off");
  } else {
    // A failed start must not reach the loader or the other features. The panel stays off in this window, with nothing left registered.
    const undo = [];
    try {
      start(scope, core, undo);
    } catch (error) {
      for (const step of undo.reverse()) {
        try {
          step();
        } catch (_) {
          // Nothing is left to undo with.
        }
      }
      core.log_once(`the which-key panel is off in a window: ${error}`);
    }
  }
}

function start(win, core, undo) {
  const doc = win.document;
  // Copies of the names and limits in src/shared/browser_module_protocol.ts. test/browser_module/whichkey.test.ts keeps them equal.
  const EXTENSION_ID = "desertfox@uhs-robert";
  const STATE_STORAGE_KEY = "desertfox_browser_module_state";
  const PROTOCOL_VERSION = 1;
  const MAX_WHICH_KEY_BYTES = 65536;
  const MAX_WHICH_KEY_PANELS = 256;
  const MAX_WHICH_KEY_MODE_PANELS = 16;
  const WHICH_KEY_MODE_SOURCES = ["sidebar", "range", "devtools", "surface", "addon_popup"];
  // Keymap mode panels are read by any mode name, so a mode added later draws with no change here. The cap, said in the hello as `m`, and the name rule bound what a state can make this file hold.
  const MAX_KEYMAP_MODES = 16;
  const DEVTOOLS_ROWS_LIST = "devtools_rows";
  const KEYMAP_MODE_NAME = /^[a-z][a-z_]{0,23}$/;
  const MAX_WHICH_KEY_ROWS = 80;
  // Said in the hello as `r`.
  const MAX_WHICH_KEY_ROOT_ROWS = 96;
  const MAX_WHICH_KEY_TITLE_PARTS = 8;
  const MAX_WHICH_KEY_LABEL_CHARS = 60;
  const MAX_WHICH_KEY_SKIP = 64;
  const MAX_WHICH_KEY_DELAY_MS = 60000;
  const MAX_KEY_CHARS = 24;
  const MAX_SEQUENCE_KEYS = 8;
  const MAX_WORKSPACE_SLOT = 32;
  const WHICH_KEY_BORDERS = ["square", "round", "chamfer"];
  const THEME_ROLES = ["bg_core", "fg_core", "primary", "secondary"];
  // The ui styles the module may draw, a copy of UI_STYLE_NAMES in src/shared/ui_style_names.ts. A name from the state is checked against this list, and the path is built from the list's own entry, never from the state's text.
  const UI_STYLE_NAMES = ["reticle", "neovim"];
  const FALLBACK_UI_STYLE = "reticle";
  const EXTENSION_BASE_URL = /^moz-extension:\/\/[0-9a-f-]+\/$/;
  const MAX_LOOK_BYTES = 65536;
  const COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
  const HTML_NS = "http://www.w3.org/1999/xhtml";
  const HOST_CLASS = "desertfox-whichkey-host";
  // The module walk has no Backspace, so Escape is the one way out of a half-typed sequence. A hold also ends on a second Space.
  const FOOTER = [["ESC", "close"]];
  const HELD_FOOTER = [["SPC", "leave"], ["ESC", "close"]];
  // Below the chrome hints' layer, so a hint label started from the panel's keys stays on top.
  const Z_INDEX = 2147483646;
  // Chrome's own font, as the status bar has it, and the corner above the status bar.
  const MODULE_CSS = `
.desertfox-whichkey {
  --desertfox-font: var(--tf-font-size, 13px) var(--tf-font-family, system-ui, sans-serif);
  bottom: calc(16px + var(--desertfox-statusbar-height, 0px));
}`;

  const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
  const { extensionStorageSession } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorage.sys.mjs");

  const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  const is_shown_text = (text, max_chars) => typeof text === "string" && text.length <= max_chars && !/[\p{Cc}\p{Cf}]/u.test(text);
  const is_key_token = (token) => typeof token === "string" && token.length > 0 && token.length <= MAX_KEY_CHARS && !/[\s\p{Cc}\p{Cf}]/u.test(token);
  const byte_size = (value) => {
    try {
      const text = JSON.stringify(value);
      return text === undefined ? Number.POSITIVE_INFINITY : new TextEncoder().encode(text).length;
    } catch (_) {
      return Number.POSITIVE_INFINITY;
    }
  };

  // which_key_panel_of: rows of known fields only, or undefined. Rows past the limit are dropped, so an overlong list never costs the others.
  function read_panel(value, max_rows = MAX_WHICH_KEY_ROWS) {
    if (!is_record(value) || !Array.isArray(value.title) || !Array.isArray(value.rows)) return undefined;
    if (value.title.length > MAX_WHICH_KEY_TITLE_PARTS || !value.title.every((part) => is_shown_text(part, MAX_WHICH_KEY_LABEL_CHARS))) return undefined;
    if (value.rows.length === 0) return undefined;
    const rows = [];
    for (const row of value.rows.slice(0, max_rows)) {
      if (!is_record(row) || !is_shown_text(row.keys, MAX_KEY_CHARS) || row.keys === "" || !is_shown_text(row.command, MAX_WHICH_KEY_LABEL_CHARS) || (row.more !== undefined && row.more !== true)) return undefined;
      if (row.slot !== undefined && !(Number.isInteger(row.slot) && row.slot >= 1 && row.slot <= MAX_WORKSPACE_SLOT)) return undefined;
      rows.push({ keys: row.keys, command: row.command, description: "", more: row.more === true, ...(row.slot !== undefined && { slot: row.slot }) });
    }
    return { title: [...value.title], rows };
  }

  // Panels by path in a Map, so no path can reach a prototype, or undefined when any is bad.
  function read_panels(value, max_panels) {
    if (!is_record(value)) return undefined;
    const paths = Object.keys(value);
    if (paths.length > max_panels) return undefined;
    const panels = new Map();
    for (const path of paths) {
      const tokens = path.split(" ");
      const panel = tokens.length <= MAX_SEQUENCE_KEYS && tokens.every(is_key_token) ? read_panel(value[path]) : undefined;
      if (!panel) return undefined;
      panels.set(path, panel);
    }
    return panels;
  }

  // which_key_table_of: the whole table, or undefined when any part of it is bad. A panel set of a source not on the list is left out.
  function read_table(value) {
    if (!is_record(value) || byte_size(value) > MAX_WHICH_KEY_BYTES) return undefined;
    const { delay_ms, skip, border } = value;
    if (!Number.isInteger(delay_ms) || delay_ms < 0 || delay_ms > MAX_WHICH_KEY_DELAY_MS || !WHICH_KEY_BORDERS.includes(border)) return undefined;
    if (skip !== undefined && !(Array.isArray(skip) && skip.length <= MAX_WHICH_KEY_SKIP && skip.every((typed) => is_shown_text(typed, MAX_KEY_CHARS * MAX_SEQUENCE_KEYS)))) return undefined;
    const panels = read_panels(value.panels, MAX_WHICH_KEY_PANELS);
    if (!panels) return undefined;
    if (value.modes !== undefined && !is_record(value.modes)) return undefined;
    const modes = new Map();
    for (const source of WHICH_KEY_MODE_SOURCES) {
      if (value.modes?.[source] === undefined) continue;
      const set = read_panels(value.modes[source], MAX_WHICH_KEY_MODE_PANELS);
      if (!set) return undefined;
      modes.set(source, set);
    }
    const root = value.root === undefined ? undefined : read_panel(value.root, MAX_WHICH_KEY_ROOT_ROWS);
    if (value.root !== undefined && !root) return undefined;
    const hint = value.hint === undefined ? undefined : read_panel(value.hint);
    if (value.hint !== undefined && !hint) return undefined;
    // Each keymap mode's panels and root list sit apart from `modes`, so a mode may share a name with a panel set or a root list `which`.
    if (value.keymap_modes !== undefined && !is_record(value.keymap_modes)) return undefined;
    const mode_names = Object.keys(value.keymap_modes ?? {}).slice(0, MAX_KEYMAP_MODES);
    if (!mode_names.every((name) => KEYMAP_MODE_NAME.test(name))) return undefined;
    const keymap_panels = new Map();
    const keymap_roots = new Map();
    for (const name of mode_names) {
      const given = value.keymap_modes[name];
      const set = is_record(given) ? read_panels(given.panels, MAX_WHICH_KEY_MODE_PANELS) : undefined;
      const mode_root = is_record(given) && given.root !== undefined ? read_panel(given.root) : undefined;
      if (!set || (given.root !== undefined && !mode_root)) return undefined;
      keymap_panels.set(name, set);
      if (mode_root) keymap_roots.set(name, mode_root);
    }
    // The extension sends the lists of the DevTools rows under a name of their own, which an older module never draws. Here they replace the pushed table's lists under `devtools`, the source that the row walk reports.
    if (keymap_panels.has(DEVTOOLS_ROWS_LIST)) {
      keymap_panels.set("devtools", keymap_panels.get(DEVTOOLS_ROWS_LIST));
      keymap_roots.delete("devtools");
      if (keymap_roots.has(DEVTOOLS_ROWS_LIST)) keymap_roots.set("devtools", keymap_roots.get(DEVTOOLS_ROWS_LIST));
    }
    const media = value.media === undefined ? undefined : read_panel(value.media);
    if (value.media !== undefined && !media) return undefined;
    // The first keys of the tree's panels that hold a workspace row, so only a sequence that can reach one asks.
    const slot_starts = new Set([...panels].flatMap(([path, panel]) => (panel.rows.some((row) => row.slot !== undefined) ? [path.split(" ")[0]] : [])));
    return { delay_ms, skip: skip === undefined ? [] : [...skip], border, panels, modes, root, hint, keymap_panels, keymap_roots, media, slot_starts };
  }

  // The state is read when a sequence starts, not watched. The extension's bucket keeps the holder it wrote until the next write, so the same holder means the same table.
  let cached = { holder: undefined, table: undefined, theme: undefined };
  function table_and_theme() {
    if (!core.may_act(win)) return undefined;
    const extension = ExtensionParent.GlobalManager.getExtension(EXTENSION_ID);
    const holder = extension && extensionStorageSession.get(extension, [STATE_STORAGE_KEY])[STATE_STORAGE_KEY];
    if (holder === undefined) return undefined;
    if (cached.holder !== holder) {
      const raw = typeof holder?.deserialize === "function" ? holder.deserialize(win, true) : holder;
      const fits = is_record(raw) && raw.v === PROTOCOL_VERSION;
      cached = { holder, table: fits ? read_table(raw.which_key) : undefined, theme: fits && is_record(raw.bar_theme) ? raw.bar_theme : undefined };
      use_style(fits ? raw.ui_style : undefined, extension);
    } else {
      ensure_look(extension);
    }
    return cached;
  }

  // ---- The look: the style's `panels.css` from the add-on package, read once per name and drawn inside the panel's own shadow root.

  // A read that has not answered by then counts as failed, so the host cannot stay hidden. A failed name is read again at a later sequence, once this long has passed.
  const LOOK_READ_TIMEOUT_MS = 1500;
  const LOOK_RETRY_MS = 30000;

  // Name to the file's text, kept only for a read that worked. `reading` holds the names with a read under way, and `failed_at` the time of each name's last failed read.
  const looks = new Map();
  const reading = new Set();
  const failed_at = new Map();
  let style_name = FALLBACK_UI_STYLE;
  const sheet_text = () => STYLE + (looks.get(style_name) ?? "") + MODULE_CSS;
  // Only a first read hides the panel. A name that failed shows structure only while a retry runs.
  const look_pending = () => reading.has(style_name) && !failed_at.has(style_name);
  function use_style(given, extension) {
    style_name = UI_STYLE_NAMES.find((name) => name === given) ?? FALLBACK_UI_STYLE;
    ensure_look(extension);
    show_look();
  }
  function ensure_look(extension) {
    if (looks.has(style_name) || reading.has(style_name)) return;
    const failed = failed_at.get(style_name);
    if (failed === undefined || win.performance.now() - failed >= LOOK_RETRY_MS) void read_look(style_name, extension);
  }
  async function read_look(name, extension) {
    // Marked before the read, so a second state before it ends starts no second read.
    reading.add(name);
    let timer;
    try {
      const base = extension?.baseURI?.spec;
      if (typeof base !== "string" || !EXTENSION_BASE_URL.test(base)) throw new Error("no add-on address");
      const deadline = new Promise((_, reject) => {
        timer = win.setTimeout(() => reject(new Error("the look read timed out")), LOOK_READ_TIMEOUT_MS);
      });
      const read = async () => {
        const response = await win.fetch(`${base}ui_styles/${name}/panels.css`);
        if (!response.ok) throw new Error(`the look file answered ${response.status}`);
        const text = await response.text();
        if (text.length > MAX_LOOK_BYTES) throw new Error("the look file is over the size cap");
        return text;
      };
      looks.set(name, await Promise.race([read(), deadline]));
      failed_at.delete(name);
    } catch (_) {
      // The panel keeps its structure only until a later read works.
      failed_at.set(name, win.performance.now());
    } finally {
      win.clearTimeout(timer);
      reading.delete(name);
    }
    show_look();
  }
  // The sheet takes the look once it is there. The host stays hidden until a first read ends, so no frame shows without a look.
  function show_look() {
    if (!surface) return;
    surface.sheet.replaceSync(sheet_text());
    surface.host.style.visibility = look_pending() ? "hidden" : "";
  }

  // ---- The panel: one host on the window's root, a closed shadow root, no pointer.

  let surface;
  const color_scheme = win.matchMedia("(prefers-color-scheme: dark)");

  function make_surface() {
    const host = doc.createElementNS(HTML_NS, "div");
    host.className = HOST_CLASS;
    host.style.cssText = `all: initial; position: fixed; inset: 0; pointer-events: none; z-index: ${Z_INDEX};`;
    const root = host.attachShadow({ mode: "closed" });
    // A constructed sheet: no inline style or style element that a chrome document's policy could refuse.
    const sheet = new win.CSSStyleSheet();
    sheet.replaceSync(sheet_text());
    root.adoptedStyleSheets = [sheet];
    if (look_pending()) host.style.visibility = "hidden";
    const text = doc.createElementNS(HTML_NS, "div");
    text.className = "desertfox-whichkey";
    root.append(text);
    return { host, text, sheet };
  }

  function apply_theme(host, theme) {
    const scheme = is_record(theme) ? theme[color_scheme.matches ? "dark" : "light"] : undefined;
    const colors = is_record(scheme) ? scheme : {};
    for (const role of THEME_ROLES) {
      const property = `--desertfox-${role.replaceAll("_", "-")}`;
      if (typeof colors[role] === "string" && COLOR.test(colors[role])) host.style.setProperty(property, colors[role]);
      else host.style.removeProperty(property);
    }
  }

  function draw(panel, table, theme, held) {
    surface ??= make_surface();
    apply_theme(surface.host, theme);
    const page_height = win.gBrowser.selectedBrowser?.getBoundingClientRect?.().height || win.innerHeight;
    const { parts, chip } = render_panel(doc, { rows: panel.rows, border: table.border }, held ? HELD_FOOTER : FOOTER, page_height);
    surface.text.replaceChildren(...parts);
    if (surface.host.parentNode !== doc.documentElement) doc.documentElement.append(surface.host);
    fit_chip(chip, panel.title);
  }

  // Whether the panel up is the root list, so `hide_root_list` leaves a prefix panel alone.
  let root_shown = false;
  // The prefix panel up, so a late workspace reply draws it again.
  let prefix_shown;
  const hide = () => {
    root_shown = false;
    prefix_shown = undefined;
    surface?.host.remove();
  };

  // ---- The live workspace rows: asked once per sequence, dropped with it.

  const own_file_url = Components.stack.filename.split(" -> ").pop();
  core.adopt(own_file_url.replace(/[^/]*$/, "desertfox-workspace-rows.js"));
  // Counts the sequences, so a reply for one that ended draws nothing.
  let sequence_count = 0;
  let workspace_rows;
  // A slot row takes its workspace's text and mark, and a slot with no workspace has no row, as on the page. An empty reply keeps the table's rows.
  const with_workspaces = (panel) => {
    if (!workspace_rows || workspace_rows.size === 0 || !panel.rows.some((row) => row.slot !== undefined)) return panel;
    const rows = panel.rows.flatMap((row) => {
      if (row.slot === undefined) return [row];
      const live = workspace_rows.get(row.slot);
      return live ? [{ ...row, command: live.text, muted: live.muted, current: live.current }] : [];
    });
    return { ...panel, rows };
  };
  // A panel left with no row shows nothing, as the page panel draws no empty list.
  const draw_prefix = ({ panel, held }) => {
    const shown = with_workspaces(panel);
    if (shown.rows.length === 0) surface?.host.remove();
    else draw(shown, sequence_table.table, sequence_table.theme, held);
  };
  function ask_workspaces(pending) {
    if (pending.source !== undefined || !sequence_table.table.slot_starts.has(pending.keys[0])) return;
    const asked = sequence_count;
    core.workspace_ask()?.(win, (rows) => {
      if (asked !== sequence_count || !sequence_table) return;
      workspace_rows = rows;
      if (prefix_shown && surface?.host.parentNode) draw_prefix(prefix_shown);
    });
  }

  // ---- When it shows: the page's own timer, fed with the module walk's keys.

  // The table and theme of the sequence under way, read once when its first key comes.
  let sequence_table;
  const same_keys = (left, right) => left.length === right.length && left.every((key, index) => key === right[index]);
  // The walk's keys have no source and read the tree's panels.
  const KEYMAP_SOURCE = "keymap:";
  const keymap_mode_of = (name) => (typeof name === "string" && name.startsWith(KEYMAP_SOURCE) ? name.slice(KEYMAP_SOURCE.length) : undefined);
  const panels_of = (table, source) => (source === undefined ? table.panels : keymap_mode_of(source) !== undefined ? table.keymap_panels.get(keymap_mode_of(source)) : table.modes.get(source));
  const follow_prefix = create_which_key_timer(
    () => sequence_table?.table.delay_ms,
    (prefix, is_current, drawn) => {
      if (!prefix) return hide();
      const panel = sequence_table && panels_of(sequence_table.table, prefix.source_)?.get(prefix.typed_.join(" "));
      // The keys may have changed with no key the core saw: a tab switch, a load, or the same keys from another source.
      const pending = core.module_pending(win);
      if (!panel || !is_current() || !pending || pending.source !== prefix.source_ || !same_keys(pending.keys, prefix.typed_)) return;
      prefix_shown = { panel, held: prefix.held_ === true };
      draw_prefix(prefix_shown);
      drawn();
    },
    () => sequence_table?.table.skip,
  );
  // The key that opened the root list reaches the watcher right after the command ran, and must not close it.
  let opening_root = false;
  const follow_keys = () => {
    if (opening_root) return;
    const pending = core.module_pending(win);
    if (!pending || pending.keys.length === 0) return end_sequence();
    const sequence_starts = sequence_table === undefined;
    sequence_table ??= table_and_theme();
    if (!sequence_table?.table) return end_sequence();
    if (sequence_starts) ask_workspaces(pending);
    // A hold shows its panel at once, since the user chose to keep the group open.
    follow_prefix({ mode: "normal", typed_: [...pending.keys], source_: pending.source, ...(pending.held && { held_: true }) }, pending.held === true);
  };
  function end_sequence() {
    sequence_table = undefined;
    workspace_rows = undefined;
    sequence_count++;
    follow_prefix(undefined);
  }

  // The root list needs no prefix. The walk's own key reaches `follow_keys` right after the command ran, so that one notice is ignored.
  // A caller outside the walk has no such notice, so the next keydown in the window closes the list too.
  let stop_root_close;
  const close_root = () => {
    stop_root_close?.();
    stop_root_close = undefined;
  };
  // `which` names the panel: "hint" is the hint mode key list, "media" the media mode key list, `keymap:<mode>` that keymap mode's root list, anything else the root list.
  const show_root = (target, shown_now, which) => {
    if (target !== win) return;
    if (!shown_now) {
      if (!root_shown) return;
      close_root();
      return end_sequence();
    }
    const shown = table_and_theme();
    const panel = keymap_mode_of(which) !== undefined ? shown?.table?.keymap_roots.get(keymap_mode_of(which)) : which === "media" ? shown?.table?.media : which === "hint" ? shown?.table?.hint : shown?.table?.root;
    if (!panel) return;
    end_sequence();
    close_root();
    draw(panel, shown.table, shown.theme);
    root_shown = true;
    opening_root = true;
    // A listener added now would also hear the key that opened the list, so it waits one microtask.
    void Promise.resolve().then(() => {
      opening_root = false;
      if (!surface?.host.parentNode) return;
      // A second show in the same turn queued its own microtask, so the older listener goes first.
      close_root();
      const close_on_key = () => (close_root(), hide());
      win.addEventListener("keydown", close_on_key, true);
      stop_root_close = () => win.removeEventListener("keydown", close_on_key, true);
    });
    return true;
  };
  undo.push(core.watch_root_list(show_root));
  undo.push(close_root);

  const stop_watching = core.watch_pending((changed) => {
    if (changed === undefined || changed === win) follow_keys();
  });
  undo.push(() => stop_watching());
  undo.push(() => end_sequence());
  undo.push(() => surface?.host.remove());

  const listen = (target, type, handler) => {
    target.addEventListener(type, handler);
    undo.push(() => target.removeEventListener(type, handler));
  };
  listen(win.gBrowser.tabContainer, "TabSelect", end_sequence);
  listen(win, "deactivate", end_sequence);
  // A load in the selected tab is another document, whose walk starts fresh. A move within the page (a fragment, pushState) keeps it.
  const progress = {
    onLocationChange(web_progress, _request, _location, flags) {
      if (web_progress?.isTopLevel !== false && !(flags & Components.interfaces.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT)) end_sequence();
    },
    QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
  };
  win.gBrowser.addProgressListener(progress);
  undo.push(() => win.gBrowser.removeProgressListener(progress));
  // The core keeps the watcher, so a closed window lets go of it here.
  win.addEventListener("unload", () => {
    for (const step of undo.splice(0).reverse()) {
      try {
        step();
      } catch (_) {
        // The window is going away.
      }
    }
  }, { once: true });
  // Last, after anything that can throw: said only once the whole feature runs, so an extension that sees the flag may send the leaf. Left on by a closing window, as the other windows still show it.
  core.set_hello_limit?.("m", MAX_KEYMAP_MODES);
  core.set_hello_limit?.("r", MAX_WHICH_KEY_ROOT_ROWS);
  core.set_hello_flag("which_key_root", true);
  core.set_hello_flag("which_key_256", true);
}
