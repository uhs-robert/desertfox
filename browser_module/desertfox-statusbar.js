// DesertFox browser module, the status bar. It draws one bar under the page area of each browser window: the mode, the half-typed keys, the macro register, the container, the scroll place and the tab place. See docs/design/browser_module.md.
// It runs in the window itself and never adopts into the core's sandbox, so a fault here cannot reach the key path. It reads the extension's state (src/shared/browser_module_protocol.ts) as foreign input, and the core for "is the module on", the part it says in the hello and the keys the module holds half typed.
// It builds DOM with createElement and textContent. No text of the state reaches markup or a style rule except as a checked color.

(function desertfox_browser_module_statusbar(scope) {
  "use strict";
  if (typeof scope.gBrowser !== "object" || scope.gBrowser === null || typeof Services.desertfox_browser_module !== "object" || Services.desertfox_browser_module === null) return;
  const LOG_PREFIX = "DesertFox status bar: ";
  // A half-updated install has an older core. Two writers of the hello would fight, so the bar stays off and the page's corner badge stays.
  if (["set_hello_flag", "watch_pending", "module_pending"].some((name) => typeof Services.desertfox_browser_module[name] !== "function")) {
    Components.utils.reportError(`${LOG_PREFIX}did not start: the core lacks the hello and pending hooks`);
    return;
  }
  const undo = [];
  try {
    start(scope, undo);
  } catch (error) {
    for (const step of undo.reverse()) {
      try {
        step();
      } catch (_) {
        // Nothing is left to undo with.
      }
    }
    Components.utils.reportError(`${LOG_PREFIX}did not start: ${error}`);
  }

  function start(win, undo) {
    const doc = win.document;
    const EXTENSION_ID = "desertfox@uhs-robert";
    const STATE_KEY = "desertfox_browser_module_state";
    const PROTOCOL_VERSION = 1;
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    // The kill switch of the bar alone, so a bar fault is turned off with the keys left alone. It is true unless set.
    const BAR_PREF = "desertfox.browser_module.statusbar";
    const SCROLL_MESSAGE = "desertfox-statusbar:scroll";
    // The core's own report of each tab, read here only for whether a field has the focus.
    const FIELD_MESSAGE = "desertfox-browser-module:report";
    const FIELD_REPORT_NOW = "desertfox-browser-module:report-now";
    const HTML_NS = "http://www.w3.org/1999/xhtml";
    const BAR_ID = "desertfox-statusbar";
    const HEIGHT_TOKEN = "--desertfox-statusbar-height";
    // The focus edge: the place of the focus (page, devtools, sidebar or strip) on the window's root and on the one region that has it. The root's frame mark says TextFox draws a border on the sidebar and the strip.
    const FOCUS_ATTRIBUTE = "desertfox-focus";
    const FRAME_ATTRIBUTE = "desertfox-focus-frame";

    // Copies of the lists in src/shared/browser_module_protocol.ts and src/shared/settings_table.ts. A name that is not here is not drawn.
    const WIDGETS = ["mode", "pending", "recording", "container", "scroll", "tabs", "url"];
    const BORDERS = ["none", "auto", "square", "round", "chamfer"];
    // The roles whose color the text style draws the mode in. The look of a role that fails the contrast check falls back to the theme text color.
    const INK_ROLES = ["normal", "insert", "ignore", "caret", "visual", "item", "media", "command"];
    const MIN_TEXT_CONTRAST = 4.5;
    const BAR_ROLES = ["bg_core", "mode_normal", "mode_insert", "mode_ignore", "mode_caret", "mode_visual", "mode_item", "mode_media", "mode_command", "error", "warn", "info", "ok", "bg_mantle", "selection", "fg_muted", "fg_core"];
    const TOAST_KINDS = ["error", "warning", "info", "success"];
    const MAX_STATE_SURFACES = 32;
    // The label of each mode, as src/shared/ui/mode_label.ts has it. Hint and command line mode get a label here because the bar overlaps nothing.
    const MODE_LABELS = { normal: "NORMAL", vim: "VIM [N]", vim_insert: "VIM [I]", vim_visual: "VIM [V]", vim_visual_line: "VIM [VL]", vim_visual_block: "VIM [VB]", vim_replace: "VIM [R]", insert: "INSERT", ignore: "IGNORE", caret: "CARET", visual: "VISUAL", visual_line: "V-LINE", media: "MEDIA", grab: "GRAB", item: "ITEM", item_visual: "VISUAL", hint: "HINT", cmdline: "COMMAND" };
    const MODE_ROLES = { normal: "normal", vim: "normal", vim_insert: "insert", vim_visual: "visual", vim_visual_line: "visual", vim_visual_block: "visual", vim_replace: "insert", insert: "insert", ignore: "ignore", caret: "caret", visual: "visual", visual_line: "visual", media: "media", grab: "normal", item: "item", item_visual: "item", hint: "normal", cmdline: "command", pass: "ignore", site: "visual" };
    const IDENTITY_COLORS = ["blue", "turquoise", "green", "yellow", "orange", "red", "pink", "purple", "toolbar"];
    // What a narrow bar drops first. The mode label is never dropped.
    const DROP_ORDER = ["url", "container", "scroll", "tabs", "recording", "pending"];
    const COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
    const MAX_URL_LABEL = 30;
    // The text of a message is drawn as text, cut to the cap the extension keeps. The extension never ends one more than 30 s ahead, so a longer claim is a bad state and draws nothing.
    const MAX_TOAST_CHARS = 200;
    const MAX_TOAST_MS = 60000;
    // A narrow bar shortens the message to no fewer characters than this before it gives up the rest.
    const MIN_MESSAGE_CHARS = 8;
    // Columns between two widgets of a side, and between the sides, counted in characters of the probe.
    const GAP_CHARS = 3;
    // A strip section adds 16px of padding and an arrow of 0.9em (about 12px), together about 3.8 characters, so each widget costs one column more than in the flat bar.
    const STRIP_GAP_CHARS = 4;

    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const { extensionStorageSession } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorage.sys.mjs");
    const { Management } = ChromeUtils.importESModule("resource://gre/modules/Extension.sys.mjs");
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
    let identities;
    try {
      identities = ChromeUtils.importESModule("resource://gre/modules/ContextualIdentityService.sys.mjs").ContextualIdentityService;
    } catch (_) {
      // No containers in this build: the container widget stays empty.
    }

    const logged = new Set();
    const log_once = (text) => {
      if (logged.has(text)) return;
      logged.add(text);
      Components.utils.reportError(LOG_PREFIX + text);
    };

    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
    const clean = (text, max) => (typeof text === "string" ? text.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, max) : "");
    const deserialized = (holder) => (typeof holder?.deserialize === "function" ? holder.deserialize(win, true) : holder);

    // ---- The text of the widgets. Copies of src/cmdline/status.ts, which test/browser_module/statusbar_labels.test.ts keeps equal.

    function parse_address(address) {
      try {
        return new win.URL(address);
      } catch (_) {
        return undefined;
      }
    }
    function security_state(address) {
      const protocol = parse_address(address)?.protocol;
      if (protocol === "https:") return "ok";
      return protocol === "http:" ? "warn" : "neutral";
    }
    function url_label(address) {
      const parsed = parse_address(address);
      const shown = parsed === undefined || parsed.host === "" ? address : parsed.host + (parsed.pathname === "/" ? "" : parsed.pathname);
      return shown.length <= MAX_URL_LABEL ? shown : `${shown.slice(0, MAX_URL_LABEL - 1)}…`;
    }
    function scroll_label(top, max) {
      if (!(max >= 1)) return "All";
      if (!(top > 0)) return "Top";
      if (top >= max - 1) return "Bot";
      return `${Math.min(99, Math.max(1, Math.round((top / max) * 100)))}%`;
    }
    // WCAG 2.x contrast of two [r, g, b] colors, each channel 0 to 255.
    function contrast_of(first, second) {
      const luminance = (rgb) => {
        const [r, g, b] = rgb.map((channel) => {
          const unit = channel / 255;
          return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const [high, low] = [luminance(first), luminance(second)].sort((a, b) => b - a);
      return (high + 0.05) / (low + 0.05);
    }
    // [r, g, b, alpha] of a checked hex color or of the `rgb(...)` and `rgba(...)` forms that getComputedStyle gives, or undefined for anything else.
    function rgb_of(text) {
      const value = String(text).trim();
      if (COLOR.test(value)) {
        const digits = value.slice(1);
        const full = digits.length <= 4 ? [...digits].map((digit) => digit + digit).join("") : digits;
        const [r, g, b, a] = [0, 2, 4, 6].map((at) => (full.length > at ? parseInt(full.slice(at, at + 2), 16) : undefined));
        return [r, g, b, a === undefined ? 1 : a / 255];
      }
      const number = "(\\d+(?:\\.\\d+)?)";
      const match = new RegExp(`^rgba?\\(\\s*${number}[,\\s]+${number}[,\\s]+${number}(?:\\s*[,/]\\s*${number}(%?))?\\s*\\)$`).exec(value);
      if (!match) return undefined;
      const alpha = match[4] === undefined ? 1 : Number(match[4]) / (match[5] === "%" ? 100 : 1);
      return [Number(match[1]), Number(match[2]), Number(match[3]), alpha];
    }
    // The opaque background behind the bar: its own, else the nearest ancestor's. Undefined when none is found or one is unreadable, so the check is skipped.
    function opaque_background_of(node) {
      for (let at = node; at; at = at.parentElement) {
        const color = rgb_of(win.getComputedStyle(at).backgroundColor);
        if (!color) return undefined;
        if (color[3] >= 1) return color;
      }
      return undefined;
    }
    const tabs_label = (index, count) => `[${index + 1}/${count}]`;
    // Reader View shows the page it holds, as the address bar does for a page in it.
    function shown_address(spec) {
      const parsed = parse_address(spec);
      if (parsed?.protocol === "about:" && parsed.pathname === "reader") {
        const original = parsed.searchParams.get("url");
        if (original) return original;
      }
      return spec;
    }

    // ---- The state the extension writes, read as foreign input.

    const state_holder = (extension) => extensionStorageSession.get(extension, [STATE_KEY])[STATE_KEY];

    // A view of the state with only what the bar reads, or undefined for a state it must not draw from: another version, no bar settings, the module's switch off.
    function read_state(raw) {
      if (!is_record(raw) || raw.v !== PROTOCOL_VERSION || !is_record(raw.bar)) return undefined;
      const list = (value) => (Array.isArray(value) && value.length <= WIDGETS.length ? [...new Set(value.filter((name) => WIDGETS.includes(name)))] : []);
      return {
        enabled: raw.enabled === true,
        left: list(raw.bar.left),
        right: list(raw.bar.right),
        border: BORDERS.includes(raw.bar.border) ? raw.bar.border : "none",
        // The flat bar is the default, so an extension that sends no look gets it too.
        look: raw.bar.look === "strip" ? "strip" : "bar",
        // Text is the default, so an extension that sends no style gets it too. The strip draws the mode as a filled section, which is the badge.
        mode_style: raw.bar.look === "strip" || raw.bar.mode_style === "badge" ? "badge" : "text",
        // On unless the extension says false, so an extension that sends no field gets the edge.
        focus_edge: raw.bar.focus_edge !== false,
        tabs: is_record(raw.tabs) ? raw.tabs : {},
        surfaces: is_record(raw.surfaces) && Object.keys(raw.surfaces).length <= MAX_STATE_SURFACES ? raw.surfaces : {},
        theme: is_record(raw.bar_theme) ? raw.bar_theme : undefined,
      };
    }

    const pending_of = (keys) => (Array.isArray(keys) ? keys.filter((key) => typeof key === "string").slice(-8).map((key) => clean(key, 16)) : []);
    const count_of = (count) => (Number.isInteger(count) && count > 0 && count <= 999999 ? count : undefined);

    // What one tab reported, with every field checked again here.
    function tab_view(record, now) {
      const view = { mode: "normal", pending: [], count: undefined, pass: false, once: false, site: "", recording: "", toast: undefined };
      if (!is_record(record)) return view;
      if (typeof record.mode === "string" && Object.hasOwn(MODE_LABELS, record.mode)) view.mode = record.mode;
      view.pending = pending_of(record.pending);
      view.count = count_of(record.count);
      view.pass = record.pass === true;
      view.once = record.once === true;
      view.site = clean(record.site, 24);
      view.recording = typeof record.recording === "string" && /^[\p{L}\p{N}"]$/u.test(record.recording) ? record.recording : "";
      view.toast = toast_view(record.toast, now);
      return view;
    }

    // The message the extension wrote for the tab, or undefined when it is malformed or over. An unknown kind draws as info.
    function toast_view(toast, now) {
      if (!is_record(toast) || !Number.isInteger(toast.id) || !Number.isFinite(toast.until) || toast.until <= now || toast.until > now + MAX_TOAST_MS) return undefined;
      const text = clean(toast.text, MAX_TOAST_CHARS);
      if (text === "") return undefined;
      return { text, kind: TOAST_KINDS.includes(toast.kind) ? toast.kind : "info", until: toast.until };
    }

    // ---- What the window says.

    const is_private = () => PrivateBrowsingUtils.isWindowPrivate(win);
    const extension_now = () => ExtensionParent.GlobalManager.getExtension(EXTENSION_ID);
    const pref_on = (name, fallback) => {
      try {
        return Services.prefs.getBoolPref(name, fallback);
      } catch (_) {
        log_once(`${name} is not true or false, so the bar stays off`);
        return false;
      }
    };
    const core = () => Services.desertfox_browser_module;
    const core_on = () => typeof core() === "object" && core() !== null;
    // One bar that fails to draw ends every bar of the process for the session, so the hello and the windows agree and the page's corner badge comes back.
    const BROKEN_FLAG = "desertfox_statusbar_broken";
    const broken = () => Services[BROKEN_FLAG] === true;
    const can_run = () => core_on() && pref_on(ENABLED_PREF, false) && pref_on(BAR_PREF, true);

    function tab_id_of(tab) {
      try {
        return String(ExtensionParent.apiManager.global.tabTracker.getId(tab));
      } catch (_) {
        return undefined;
      }
    }

    // ---- The scroll place of a page the extension cannot reach, from a frame script. Each window listens for its own tabs, so no listener the process keeps holds a closed window.

    const FRAME_FLAG = "desertfox_statusbar_frame";
    // The newest report of each of this window's tabs, by <browser>.
    const scrolls = new WeakMap();

    // Runs in each tab. It reports only for pages that have no scroll report from DesertFox's page code: about: and add-on pages, view-source:, the PDF viewer, Reader View, blob: pages, the JSON viewer and Firefox's error pages. A web page costs no message.
    function scroll_frame_script() {
      const MESSAGE = "desertfox-statusbar:scroll";
      const PREFS = ["desertfox.browser_module.enabled", "desertfox.browser_module.statusbar"];
      const LOCKED_SCHEMES = ["about:", "chrome:", "resource:", "moz-extension:", "view-source:", "blob:"];
      // The JSON viewer shows an http, https or file response under its own principal, and no web page holds a resource: principal.
      const JSON_VIEWER_PRINCIPAL = "resource://devtools/client/jsonview/";
      // An error page keeps the failed site's address as its location, so only its about: content principal and its own document address name it. A web page's principal is http or https.
      const ERROR_ADDRESS = /^about:(?:neterror|certerror|httpsonlyerror|blocked)\?/i;
      const THROTTLE_MS = 100;
      const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
      let timer = 0;
      const prefs_on = () => {
        try {
          return PREFS.every((name) => Services.prefs.getBoolPref(name, name.endsWith("statusbar")));
        } catch (_) {
          return false;
        }
      };
      // The same test as `page_kind_of` in desertfox-locked-pages.js: the principal, then the document's own address.
      function is_json_viewer(doc) {
        return doc.nodePrincipal.spec === JSON_VIEWER_PRINCIPAL && /^(?:https?|file):/.test(doc.documentURI);
      }
      // The viewer's document never scrolls. Each tab (JSON, Raw Data, Headers) scrolls its own panel, and only the shown tab's panel has a height.
      function shown_panel(doc) {
        return [...doc.querySelectorAll(".panelContent")].find((panel) => panel.clientHeight > 0);
      }
      function is_error_page(doc) {
        const principal = doc.nodePrincipal;
        return principal.isContentPrincipal === true && !principal.isSystemPrincipal && !principal.addonId && principal.schemeIs("about") && ERROR_ADDRESS.test(String(doc.documentURI ?? ""));
      }
      function report() {
        timer = 0;
        try {
          const win = content;
          const doc = win?.document;
          if (!doc || !win.windowGlobalChild || !prefs_on()) return;
          const is_pdf = doc.contentType === "application/pdf";
          if (!is_pdf && !LOCKED_SCHEMES.includes(win.location.protocol) && !is_json_viewer(doc) && !is_error_page(doc)) return;
          const box = is_pdf ? doc.getElementById("viewerContainer") : is_json_viewer(doc) ? shown_panel(doc) : doc.scrollingElement;
          if (!box) return;
          sendAsyncMessage(MESSAGE, { inner: win.windowGlobalChild.innerWindowId, top: box.scrollTop, max: box.scrollHeight - box.clientHeight });
        } catch (_) {
          // A document going away mid-report sends nothing. The next scroll covers it.
        }
      }
      const soon = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(report, THROTTLE_MS);
      };
      addEventListener("scroll", (event) => (event.target === content?.document || event.target?.id === "viewerContainer" || event.target?.classList?.contains("panelContent")) && soon(), true);
      // A tab switch or a tree fold in the viewer changes the shown panel or its height without a scroll. DesertFox's own hint click is untrusted, so the listener asks for untrusted events.
      for (const type of ["click", "keyup"]) addEventListener(type, () => content?.document && is_json_viewer(content.document) && soon(), true, true);
      for (const type of ["pageshow", "load"]) addEventListener(type, (event) => event.target === content?.document && soon(), true);
      addMessageListener("desertfox-statusbar:report-now", soon);
      soon();
    }

    function on_scroll_message(message) {
      try {
        const data = message.data;
        if (!win.gBrowser.getTabForBrowser(message.target) || !is_record(data) || typeof data.inner !== "number" || typeof data.top !== "number" || typeof data.max !== "number") return;
        scrolls.set(message.target, { inner: data.inner, top: data.top, max: data.max });
        schedule();
      } catch (error) {
        log_once(`a scroll report was dropped after an error: ${error}`);
      }
    }

    // The frame script stays loaded for the session, as the core's do. It checks the prefs itself.
    function load_frame_script() {
      if (Services[FRAME_FLAG]) return;
      Services[FRAME_FLAG] = true;
      Services.mm.loadFrameScript("data:application/javascript;charset=utf-8," + encodeURIComponent(`(${scroll_frame_script})();`), true);
    }

    // The newest field report of each of this window's tabs, by <browser>.
    const fields = new WeakMap();

    function on_field_message(message) {
      try {
        const data = message.data;
        if (!win.gBrowser.getTabForBrowser(message.target) || !is_record(data) || typeof data.inner !== "number" || typeof data.listeners !== "number" || typeof data.field !== "boolean") return;
        fields.set(message.target, { inner: data.inner, listeners: data.listeners, field: data.field });
        schedule();
      } catch (error) {
        log_once(`a field report was dropped after an error: ${error}`);
      }
    }

    // Chrome hints put this layer in the window while their labels show over one of Firefox's own pages, which has no tab record to say so.
    const PAGE_HINTS_CLASS = "desertfox-page-hints";
    const page_hints_shown = () => [...(doc.documentElement?.children ?? [])].some((child) => child.className === PAGE_HINTS_CLASS);

    // The keys type into a field on a page with no DesertFox code and no tab record, so the bar says INSERT, as it does on a web page.
    function field_has_focus(browser, record) {
      if (record?.live === true) return false;
      const report = fields.get(browser);
      return report !== undefined && report.inner === browser.innerWindowID && report.listeners === 0 && report.field;
    }

    // The commands feature sets these on the tab's <browser> while the tab is in insert or ignore mode or has pass-next armed. The document id says which load it was set in, so a flag a load ended shows nothing.
    const MODULE_MODE_ATTRIBUTE = "desertfox-module-mode";
    const MODULE_DOCUMENT_ATTRIBUTE = "desertfox-module-document";
    // The media feature sets its own while the tab is in the media mode, with the document it started in as the value.
    const MODULE_MEDIA_ATTRIBUTE = "desertfox-module-media";
    // The grab feature's, the same way, while the tab is in the grab mode of `;Gg`.
    const MODULE_GRAB_ATTRIBUTE = "desertfox-module-grab";
    function module_mode_of(browser, record) {
      if (record?.live === true) return undefined;
      const mode = browser.getAttribute(MODULE_MODE_ATTRIBUTE);
      if (mode === null && browser.getAttribute(MODULE_MEDIA_ATTRIBUTE) === String(browser.innerWindowID)) return "media";
      if (mode === null && browser.getAttribute(MODULE_GRAB_ATTRIBUTE) === String(browser.innerWindowID)) return "grab";
      if (mode !== "insert" && mode !== "ignore" && mode !== "pass") return undefined;
      return browser.getAttribute(MODULE_DOCUMENT_ATTRIBUTE) === String(browser.innerWindowID) ? mode : undefined;
    }

    // ---- The model: what each widget says now. No DOM and no layout read.

    function container_of(tab) {
      const id = tab.userContextId;
      if (!identities || !Number.isInteger(id) || id <= 0 || is_private()) return undefined;
      const identity = identities.getPublicIdentityFromId(id);
      if (!identity) return undefined;
      return { text: clean(identities.getUserContextLabel(id), 40), color: IDENTITY_COLORS.includes(identity.color) ? identity.color : "toolbar" };
    }

    function tab_place(tab) {
      const tabs = win.gBrowser.visibleTabs;
      const index = tabs.indexOf(tab);
      return index < 0 ? undefined : tabs_label(index, tabs.length);
    }

    // The role a tab's mode draws in. Pass-next wins over the one-shot normal prefix, a site label has its own role.
    function mode_role_of(view) {
      return view.pass ? MODE_ROLES.pass : view.once ? MODE_ROLES.normal : view.site ? MODE_ROLES.site : MODE_ROLES[view.mode];
    }

    // `facts` is everything the widgets need from the window, so the model is a plain function of them.
    function widget_of(name, facts) {
      const view = facts.view;
      if (name === "mode") {
        if (!facts.enabled) return undefined;
        // Pass-next wins over the one-shot normal prefix, which shows the mode it returns to in parentheses.
        const base = view.pass ? "PASS" : view.site || MODE_LABELS[view.mode];
        const label = view.once && !view.pass ? `(${base})` : base;
        // `pad` is the columns the style adds around the label: the badge's padding, or the text style's dashes.
        return { name, text: label, role: mode_role_of(view), pad: facts.mode_style === "badge" ? 2 : 6 };
      }
      if (name === "pending") {
        const text = (view.count ?? "") + view.pending.join("");
        return text === "" ? undefined : { name, text };
      }
      if (name === "message") return view.toast === undefined || facts.now >= view.toast.until ? undefined : { name, text: view.toast.text, kind: view.toast.kind };
      if (name === "recording") return view.recording === "" ? undefined : { name, text: `recording @${view.recording}` };
      if (name === "container") return facts.container && facts.container.text !== "" ? { name, text: facts.container.text, color: facts.container.color } : undefined;
      if (name === "scroll") return facts.scroll ? { name, text: scroll_label(facts.scroll.top, facts.scroll.max) } : undefined;
      if (name === "tabs") return facts.place === undefined ? undefined : { name, text: facts.place };
      if (name === "url") {
        if (facts.private || facts.spec === undefined) return undefined;
        const address = shown_address(facts.spec);
        return { name, text: url_label(address), title: clean(address, 200), security: security_state(address) };
      }
      return undefined;
    }

    function widgets_for(names, facts) {
      const out = [];
      for (const name of names) {
        try {
          const widget = widget_of(name, facts);
          if (widget) out.push(widget);
        } catch (error) {
          // One failing widget blanks itself and not the bar.
          log_once(`the ${name} widget failed: ${error}`);
        }
      }
      return out;
    }

    const widget_chars = (widget) => [...widget.text].length + (widget.name === "container" ? 2 : widget.name === "mode" ? widget.pad : 0);

    // While a message shows it takes the place of the pending keys and the macro register, on the side the settings give the first of them. With neither set it follows the mode badge. It never takes the mode's place.
    function names_with_message(left, right) {
      const holds = (name) => name === "pending" || name === "recording";
      if (![...left, ...right].some(holds)) {
        const at = left.indexOf("mode") + 1;
        return [[...left.slice(0, at), "message", ...left.slice(at)], right];
      }
      let placed = false;
      const swap = (side) =>
        side.flatMap((name) => {
          if (!holds(name)) return [name];
          if (placed) return [];
          placed = true;
          return ["message"];
        });
      return [swap(left), swap(right)];
    }

    // Drops the widgets of the lowest priority until the two sides fit `columns` characters, then shortens the message, which is the last to go. `columns` is undefined before the bar has a width.
    function fit(left, right, columns, gap_chars) {
      if (columns === undefined) return [left, right];
      const chars = (side) => side.reduce((sum, widget) => sum + widget_chars(widget) + gap_chars, 0);
      let kept = [left, right];
      for (const name of DROP_ORDER) {
        if (chars(kept[0]) + chars(kept[1]) <= columns) break;
        kept = kept.map((side) => side.filter((widget) => widget.name !== name));
      }
      const over = chars(kept[0]) + chars(kept[1]) - columns;
      if (over > 0) kept = kept.map((side) => side.map((widget) => (widget.name === "message" ? shortened(widget, over) : widget)));
      return kept;
    }
    function shortened(widget, over) {
      const letters = [...widget.text];
      const keep = Math.max(MIN_MESSAGE_CHARS, letters.length - over);
      return keep >= letters.length ? widget : { ...widget, text: `${letters.slice(0, keep - 1).join("")}…`, title: widget.text };
    }

    // ---- The look.

    const CSS = `
#${BAR_ID} {
  --dfx-gap: 8px;
  --dfx-radius: 0px; --dfx-cut: 12px; --dfx-bw: 1px; --dfx-outside: var(--tf-bg, var(--toolbar-bgcolor, -moz-dialog));
  display: flex; flex: none; align-items: center; justify-content: space-between; gap: 16px;
  box-sizing: border-box; position: relative; z-index: 5; overflow: hidden; white-space: pre;
  min-height: 24px; padding: 2px 8px;
  background: var(--toolbar-bgcolor, -moz-dialog); color: var(--toolbar-color, -moz-dialogtext);
  border-top: 1px solid var(--panel-border-color, color-mix(in srgb, currentColor 25%, transparent));
  font-family: var(--tf-font-family, system-ui); font-size: var(--tf-font-size, 13px);
  --desertfox-bg-core: #0c0e13; --desertfox-mode-normal: #7fa3c9; --desertfox-mode-insert: #ffa0a0; --desertfox-mode-ignore: #717a84;
  --desertfox-mode-caret: #f0e68c; --desertfox-mode-visual: #ffba75; --desertfox-mode-item: #c695ff; --desertfox-mode-media: #a3e39a;
  --desertfox-error: #ffa0a0; --desertfox-warn: #f0e68c; --desertfox-info: #81c0ff; --desertfox-ok: #a3e39a;
  --desertfox-bg-mantle: #141c24; --desertfox-selection: #1e2a38; --desertfox-fg-muted: #9aa4b0; --desertfox-fg-core: #d7dde5;
  --dfx-accent: var(--desertfox-mode-normal);
}
#${BAR_ID}[data-textfox] {
  margin: 0 var(--dfx-gap) var(--dfx-gap); padding: 4px 8px; background: var(--tf-bg, -moz-dialog);
  --dfx-bw: var(--tf-border-width, 2px);
  border: var(--dfx-bw) solid var(--tf-border, var(--panel-border-color));
  border-radius: var(--dfx-radius); transition: border-color var(--tf-border-transition, 0.2s ease);
  --tf-bevel-line: var(--tf-border);
}
#${BAR_ID}[data-textfox]:hover { border-color: var(--tf-accent, currentColor); --tf-bevel-line: var(--tf-accent); }
#${BAR_ID}[data-corner="none"] { border: 0; padding: 4px 8px; }
#${BAR_ID}[data-corner="round"] { --dfx-radius: var(--dfx-round, 6px); }
/* The polygon cuts the bar itself, so the square border corner is gone. overflow is visible here because hidden would clip the ::after to the padding box, and the polygon already clips everything to the border box. */
#${BAR_ID}[data-corner="chamfer"] {
  overflow: visible;
  clip-path: polygon(var(--dfx-cut) 0, calc(100% - var(--dfx-cut)) 0, 100% var(--dfx-cut), 100% calc(100% - var(--dfx-cut)), calc(100% - var(--dfx-cut)) 100%, var(--dfx-cut) 100%, 0 calc(100% - var(--dfx-cut)), 0 var(--dfx-cut));
}
#${BAR_ID}[data-corner="chamfer"]::after {
  content: ""; position: absolute; inset: calc(-1 * var(--dfx-bw)); pointer-events: none;
  background:
    linear-gradient(135deg, var(--dfx-outside) 50%, var(--tf-bevel-line, currentColor) 50%, var(--tf-bevel-line, currentColor) calc(50% + var(--dfx-bw)), transparent calc(50% + var(--dfx-bw))) left top / var(--dfx-cut) var(--dfx-cut) no-repeat,
    linear-gradient(225deg, var(--dfx-outside) 50%, var(--tf-bevel-line, currentColor) 50%, var(--tf-bevel-line, currentColor) calc(50% + var(--dfx-bw)), transparent calc(50% + var(--dfx-bw))) right top / var(--dfx-cut) var(--dfx-cut) no-repeat,
    linear-gradient(315deg, var(--dfx-outside) 50%, var(--tf-bevel-line, currentColor) 50%, var(--tf-bevel-line, currentColor) calc(50% + var(--dfx-bw)), transparent calc(50% + var(--dfx-bw))) right bottom / var(--dfx-cut) var(--dfx-cut) no-repeat,
    linear-gradient(45deg, var(--dfx-outside) 50%, var(--tf-bevel-line, currentColor) 50%, var(--tf-bevel-line, currentColor) calc(50% + var(--dfx-bw)), transparent calc(50% + var(--dfx-bw))) left bottom / var(--dfx-cut) var(--dfx-cut) no-repeat;
  transition: --tf-bevel-line var(--tf-border-transition, 0.2s ease);
}
/* Without TextFox only the top border exists, so the padding box already meets the border box on the other three sides. */
#${BAR_ID}:not([data-textfox])[data-corner="chamfer"]::after { inset: calc(-1 * var(--dfx-bw)) 0 0; }
#${BAR_ID}:not([data-on]),
:root[inFullscreen] #${BAR_ID},
:root[customizing] #${BAR_ID} { display: none; }
#${BAR_ID} .dfx-side { display: flex; align-items: center; gap: 12px; min-width: 0; }
#${BAR_ID} .dfx-right { margin-inline-start: auto; }
#${BAR_ID} .dfx-widget { display: inline-flex; align-items: center; gap: 6px; }
#${BAR_ID} .dfx-mode { padding: 0 8px; border-radius: calc(var(--dfx-radius) / 2); color: var(--desertfox-bg-core); font-weight: bold; }
#${BAR_ID} .dfx-mode[data-role="normal"] { background: var(--desertfox-mode-normal); }
#${BAR_ID} .dfx-mode[data-role="insert"] { background: var(--desertfox-mode-insert); }
#${BAR_ID} .dfx-mode[data-role="ignore"] { background: var(--desertfox-mode-ignore); }
#${BAR_ID} .dfx-mode[data-role="caret"] { background: var(--desertfox-mode-caret); }
#${BAR_ID} .dfx-mode[data-role="visual"] { background: var(--desertfox-mode-visual); }
#${BAR_ID} .dfx-mode[data-role="item"] { background: var(--desertfox-mode-item); }
#${BAR_ID} .dfx-mode[data-role="media"] { background: var(--desertfox-mode-media); }
#${BAR_ID} .dfx-mode[data-role="command"] { background: var(--desertfox-mode-command, var(--desertfox-mode-normal)); }
#${BAR_ID}:not([data-mode-style="badge"]) .dfx-mode { padding: 0; gap: 0; border-radius: 0; background: none; }
#${BAR_ID}:not([data-mode-style="badge"]) .dfx-mode::before { content: "-- "; }
#${BAR_ID}:not([data-mode-style="badge"]) .dfx-mode::after { content: " --"; }
#${BAR_ID}:not([data-mode-style="badge"]) .dfx-mode[data-role="normal"] { color: var(--dfx-ink-normal, var(--desertfox-mode-normal)); }
#${BAR_ID}:not([data-mode-style="badge"]) .dfx-mode[data-role="insert"] { color: var(--dfx-ink-insert, var(--desertfox-mode-insert)); }
#${BAR_ID}:not([data-mode-style="badge"]) .dfx-mode[data-role="ignore"] { color: var(--dfx-ink-ignore, var(--desertfox-mode-ignore)); }
#${BAR_ID}:not([data-mode-style="badge"]) .dfx-mode[data-role="caret"] { color: var(--dfx-ink-caret, var(--desertfox-mode-caret)); }
#${BAR_ID}:not([data-mode-style="badge"]) .dfx-mode[data-role="visual"] { color: var(--dfx-ink-visual, var(--desertfox-mode-visual)); }
#${BAR_ID}:not([data-mode-style="badge"]) .dfx-mode[data-role="item"] { color: var(--dfx-ink-item, var(--desertfox-mode-item)); }
#${BAR_ID}:not([data-mode-style="badge"]) .dfx-mode[data-role="media"] { color: var(--dfx-ink-media, var(--desertfox-mode-media)); }
#${BAR_ID}:not([data-mode-style="badge"]) .dfx-mode[data-role="command"] { color: var(--dfx-ink-command, var(--desertfox-mode-command, var(--desertfox-mode-normal))); }
#${BAR_ID} .dfx-message[data-kind="error"] { color: var(--desertfox-error); }
#${BAR_ID} .dfx-message[data-kind="warning"] { color: var(--desertfox-warn); }
#${BAR_ID} .dfx-message[data-kind="info"] { color: var(--desertfox-info); }
#${BAR_ID} .dfx-message[data-kind="success"] { color: var(--desertfox-ok); }
#${BAR_ID} .dfx-recording { color: var(--desertfox-mode-insert); }
#${BAR_ID} .dfx-url[data-security="ok"] { color: var(--desertfox-mode-media); }
#${BAR_ID} .dfx-url[data-security="warn"] { color: var(--desertfox-mode-visual); }
#${BAR_ID} .dfx-dot { width: 0.7em; height: 0.7em; border-radius: 50%; background: currentColor; }
#${BAR_ID} .dfx-dot[data-color="blue"] { background: var(--identity-icon-color-blue, #37adff); }
#${BAR_ID} .dfx-dot[data-color="turquoise"] { background: var(--identity-icon-color-turquoise, #00c79a); }
#${BAR_ID} .dfx-dot[data-color="green"] { background: var(--identity-icon-color-green, #51cd00); }
#${BAR_ID} .dfx-dot[data-color="yellow"] { background: var(--identity-icon-color-yellow, #ffcb00); }
#${BAR_ID} .dfx-dot[data-color="orange"] { background: var(--identity-icon-color-orange, #ff9f00); }
#${BAR_ID} .dfx-dot[data-color="red"] { background: var(--identity-icon-color-red, #ff613d); }
#${BAR_ID} .dfx-dot[data-color="pink"] { background: var(--identity-icon-color-pink, #ff4bda); }
#${BAR_ID} .dfx-dot[data-color="purple"] { background: var(--identity-icon-color-purple, #af51f5); }
/* The strip look: joined sections, each a fill with a powerline arrow that blends it into its neighbor. A section is an accent (the mode color, for the mode and the tab place) or inner (the theme's selection color, for the rest). It ignores the corner and TextFox's pane, so the bar spans the window. */
#${BAR_ID}[data-look="strip"], #${BAR_ID}[data-look="strip"][data-textfox], #${BAR_ID}[data-look="strip"][data-corner] {
  margin: 0; padding: 0; gap: 0; border: 0; border-radius: 0; overflow: hidden; clip-path: none; min-height: 24px;
  background: var(--desertfox-bg-mantle); color: var(--desertfox-fg-muted);
}
#${BAR_ID}[data-look="strip"][data-corner]::after { display: none; }
${INK_ROLES.map((role) => `#${BAR_ID}[data-look="strip"][data-mode-role="${role}"] { --dfx-accent: var(--desertfox-mode-${role}${role === "command" ? ", var(--desertfox-mode-normal)" : ""}); --dfx-inner-ink: var(--dfx-ink-${role}, var(--dfx-accent)); }`).join("\n")}
#${BAR_ID}[data-look="strip"] .dfx-side { gap: 0; align-self: stretch; }
#${BAR_ID} .dfx-seg { display: flex; align-items: center; align-self: stretch; gap: 12px; padding: 0 8px; }
#${BAR_ID} .dfx-seg[data-tone="accent"] { background: var(--dfx-accent); color: var(--desertfox-bg-core); font-weight: bold; }
#${BAR_ID} .dfx-seg[data-tone="inner"] { background: var(--desertfox-selection); color: var(--dfx-inner-ink, var(--dfx-accent)); }
#${BAR_ID}[data-look="strip"] .dfx-mode[data-role] { padding: 0; background: none; border-radius: 0; color: inherit; }
#${BAR_ID}[data-look="strip"] .dfx-seg .dfx-recording, #${BAR_ID}[data-look="strip"] .dfx-seg .dfx-url[data-security] { color: inherit; }
/* An arrow is an empty box as high as its section. The box wears the color it leads into, and its ::before wears the color it leaves as a triangle. The triangle and the box shadow reach 1px under the neighbors, and the triangle is a full-height rectangle over that pixel so its slope starts exactly at the section edge, so no hairline shows between them at a fractional scale. */
#${BAR_ID} .dfx-sep { position: relative; align-self: stretch; flex: none; width: 0.9em; background: var(--dfx-to); }
#${BAR_ID} .dfx-sep::before { content: ""; position: absolute; top: 0; bottom: 0; background: var(--dfx-from); }
#${BAR_ID} .dfx-sep[data-dir="right"] { box-shadow: 1px 0 0 var(--dfx-to); }
#${BAR_ID} .dfx-sep[data-dir="right"]::before { left: -1px; right: 0; clip-path: polygon(0 0, 1px 0, 100% 50%, 1px 100%, 0 100%); }
#${BAR_ID} .dfx-sep[data-dir="left"] { box-shadow: -1px 0 0 var(--dfx-to); }
#${BAR_ID} .dfx-sep[data-dir="left"]::before { left: 0; right: -1px; clip-path: polygon(100% 0, calc(100% - 1px) 0, 0 50%, calc(100% - 1px) 100%, 100% 100%); }
#${BAR_ID} .dfx-sep[data-from="accent"] { --dfx-from: var(--dfx-accent); }
#${BAR_ID} .dfx-sep[data-from="inner"] { --dfx-from: var(--desertfox-selection); }
#${BAR_ID} .dfx-sep[data-to="accent"] { --dfx-to: var(--dfx-accent); }
#${BAR_ID} .dfx-sep[data-to="inner"] { --dfx-to: var(--desertfox-selection); }
#${BAR_ID} .dfx-sep[data-to="bar"] { --dfx-to: var(--desertfox-bg-mantle); }
#${BAR_ID} .dfx-probe { position: absolute; visibility: hidden; pointer-events: none; }
#${BAR_ID} .dfx-live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; pointer-events: none; }
`;

    // The focus edge. It loads as a user sheet, the origin of userChrome.css, because an author rule cannot beat a user !important rule whatever its specificity. TextFox sets the border of the sidebar and the strip with !important, so with TextFox these rules win by specificity inside the same origin.
    const EDGE_CSS = `
:root[${FOCUS_ATTRIBUTE}] [${FOCUS_ATTRIBUTE}]:not(#_) {
  outline: var(--tf-border-width, 2px) solid var(--tf-accent, Highlight) !important;
  outline-offset: calc(-1 * var(--tf-border-width, 2px)) !important;
}
:root[${FOCUS_ATTRIBUTE}][${FRAME_ATTRIBUTE}] #sidebar-box[${FOCUS_ATTRIBUTE}]:not(#_),
:root[${FOCUS_ATTRIBUTE}][${FRAME_ATTRIBUTE}] box#vertical-tabs[${FOCUS_ATTRIBUTE}]:not(#_) {
  border-color: var(--tf-accent, Highlight) !important;
  --tf-bevel-line: var(--tf-accent, Highlight) !important;
  outline: none !important;
}
`;

    // ---- The DOM.

    const browser_box = doc.getElementById("browser");
    if (!browser_box) {
      log_once("the browser area was not found, so no bar is drawn");
      return;
    }
    if (doc.getElementById(BAR_ID)) return;
    const el = (tag, class_name) => {
      const node = doc.createElementNS(HTML_NS, tag);
      if (class_name) node.className = class_name;
      return node;
    };
    const bar = el("div");
    bar.id = BAR_ID;
    bar.setAttribute("role", "status");
    bar.setAttribute("aria-live", "off");
    const left_side = el("div", "dfx-side dfx-left");
    const right_side = el("div", "dfx-side dfx-right");
    const live = el("div", "dfx-live");
    live.setAttribute("aria-live", "polite");
    const probe = el("span", "dfx-probe");
    probe.textContent = "MMMMMMMMMM";
    bar.append(left_side, right_side, live, probe);
    const sheet_uri = "data:text/css;charset=utf-8," + encodeURIComponent(CSS);
    const sheet_type = win.windowUtils.AUTHOR_SHEET;
    win.windowUtils.loadSheetUsingURIString(sheet_uri, sheet_type);
    undo.push(() => win.windowUtils.removeSheetUsingURIString(sheet_uri, sheet_type));
    browser_box.after(bar);
    undo.push(() => bar.remove());
    const root = doc.documentElement;
    undo.push(() => root.style.removeProperty(HEIGHT_TOKEN));
    root.style.setProperty(HEIGHT_TOKEN, "0px");

    // ---- Drawing. Everything marks dirty and one frame draws.

    let extension_for_listening;
    let stop_listening = () => undefined;
    let state;
    let columns;
    let char_px = 0;
    let last_model = "";
    let last_theme = "";
    let last_look = "";
    // The look the text-style ink was last checked for: the theme, the look and the style together, since the bar background moves with any of them.
    let last_ink = "";
    let announced = "";
    let frame_pending = false;
    let closed = false;
    let was_running = false;
    const color_scheme = win.matchMedia("(prefers-color-scheme: dark)");

    function current_state() {
      const extension = extension_now();
      if (!extension || !can_run() || broken() || (is_private() && !extension.privateBrowsingAllowed)) return undefined;
      const holder = state_holder(extension);
      return holder === undefined ? undefined : read_state(deserialized(holder));
    }

    // A locked page or chrome has no record, so the keys the module holds half typed show when DesertFox holds none. DesertFox's own keys and count win.
    function add_module_pending(view) {
      if (view.pending.length > 0 || view.count !== undefined) return;
      let held;
      try {
        held = core().module_pending(win);
      } catch (error) {
        log_once(`the module's pending keys were not read: ${error}`);
        return;
      }
      if (!is_record(held)) return;
      view.pending = pending_of(held.keys);
      view.count = count_of(held.count);
    }

    // The entry of the sidebar panel of another add-on that holds the focus, which the extension keeps by the panel's `browserId`. The focused element is that panel's own <browser>, with no walk through frames. Undefined for any other focus.
    function focused_panel_entry(view_state) {
      const focused = doc.commandDispatcher?.focusedElement;
      const id = focused?.localName === "browser" && Number.isSafeInteger(focused.browserId) ? String(focused.browserId) : undefined;
      return id !== undefined && Object.hasOwn(view_state.surfaces, id) && is_record(view_state.surfaces[id]) ? view_state.surfaces[id] : undefined;
    }

    // The vim session of a search box in the sidebar, which the vim field feature marks on the sidebar's <browser>: { mode, pending, toast? }. Only while the focus is in that sidebar's page.
    const VIM_FIELD_ATTRIBUTE = "desertfox-vim-field";
    function vim_field_entry() {
      const sidebar = win.SidebarController?.browser;
      const text = sidebar?.getAttribute?.(VIM_FIELD_ATTRIBUTE);
      if (!text || !sidebar.contentDocument || doc.commandDispatcher?.focusedElement?.ownerDocument !== sidebar.contentDocument) return undefined;
      try {
        const entry = JSON.parse(text);
        return is_record(entry) ? entry : undefined;
      } catch (_) {
        return undefined;
      }
    }

    function facts_of(view_state) {
      const tab = win.gBrowser.selectedTab;
      const browser = win.gBrowser.selectedBrowser;
      const id = tab_id_of(tab);
      const record = id !== undefined && Object.hasOwn(view_state.tabs, id) ? view_state.tabs[id] : undefined;
      const scroll = scrolls.get(browser);
      const now = Date.now();
      const view = tab_view(record, now);
      const panel = focused_panel_entry(view_state);
      // A panel shows its own mode and keys. It has no site label, and the recording and the message slot stay the tab's.
      const field = panel ? undefined : vim_field_entry();
      if (panel) Object.assign(view, tab_view(panel, now), { site: "", recording: view.recording, toast: view.toast });
      else if (field) {
        const shown = tab_view(field, now);
        Object.assign(view, shown, { site: "", recording: view.recording, toast: shown.toast ?? view.toast });
      } else add_tab_modes(view, browser, record);
      return {
        enabled: view_state.enabled,
        mode_style: view_state.mode_style,
        mode_role: mode_role_of(view),
        view,
        now,
        container: container_of(tab),
        scroll: scroll && scroll.inner === browser.innerWindowID ? scroll : undefined,
        place: tab_place(tab),
        spec: browser.currentURI?.spec,
        private: is_private(),
      };
    }

    function add_tab_modes(view, browser, record) {
      add_module_pending(view);
      // An older core has no module_once.
      if (typeof core().module_once === "function" && core().module_once(win) === true) view.once = true;
      // The module's own mode wins over the field inference: INSERT from `i` stays with no field, and IGNORE shows at all.
      const held = module_mode_of(browser, record);
      if (view.mode === "normal" && page_hints_shown()) view.mode = "hint";
      else if (view.mode === "normal" && (held === "insert" || held === "ignore" || held === "media" || held === "grab")) view.mode = held;
      else if (view.mode === "normal" && field_has_focus(browser, record)) view.mode = "insert";
      if (held === "pass") view.pass = true;
    }

    function apply_theme(theme) {
      const scheme = color_scheme.matches ? "dark" : "light";
      const colors = is_record(theme) && is_record(theme[scheme]) ? theme[scheme] : {};
      const text = JSON.stringify(BAR_ROLES.map((role) => (typeof colors[role] === "string" && COLOR.test(colors[role]) ? colors[role] : "")));
      if (text === last_theme) return;
      last_theme = text;
      for (const role of BAR_ROLES) {
        const property = `--desertfox-${role.replaceAll("_", "-")}`;
        if (typeof colors[role] === "string" && COLOR.test(colors[role])) bar.style.setProperty(property, colors[role]);
        else bar.style.removeProperty(property);
      }
    }

    // Reads the owner's chrome style once per change of the look: whether TextFox variables are present and which corner the panes have. Not a per-render read.
    function apply_look(border) {
      const root_style = win.getComputedStyle(root);
      const textfox = root_style.getPropertyValue("--tf-bg").trim() !== "";
      has_textfox = textfox;
      let corner = border;
      let cut = "12px";
      let radius = "6px";
      if (border === "auto") {
        const rounding = parseFloat(root_style.getPropertyValue("--tf-rounding"));
        const nav = doc.getElementById("nav-bar");
        const after = nav ? win.getComputedStyle(nav, "::after") : undefined;
        if (rounding > 0) {
          corner = "round";
          radius = `${Math.min(rounding, 24)}px`;
        } else if (textfox && after && after.content === '""') {
          corner = "chamfer";
          const size = parseFloat(after.backgroundSize);
          if (size >= 4 && size <= 24) cut = `${size}px`;
        } else corner = "square";
      }
      const text = [textfox, corner, cut, radius].join("|");
      if (text === last_look) return;
      last_look = text;
      if (textfox) bar.setAttribute("data-textfox", "");
      else bar.removeAttribute("data-textfox");
      bar.setAttribute("data-corner", corner);
      bar.style.setProperty("--dfx-cut", cut);
      bar.style.setProperty("--dfx-round", radius);
    }

    // The text color for a mode role whose own color fails against `background`: the strip tries its muted and core text roles, the flat bar the toolbar's text color, and both end in black or white, whichever reads better.
    function ink_fallback(style, background, look) {
      const candidates = look === "strip" ? ["--desertfox-fg-muted", "--desertfox-fg-core"].map((name) => [`var(${name})`, rgb_of(style.getPropertyValue(name))]) : [["var(--toolbar-color, -moz-dialogtext)", rgb_of(style.color)]];
      const readable = candidates.find(([, color]) => color && contrast_of(color, background) >= MIN_TEXT_CONTRAST);
      if (readable) return readable[0];
      return contrast_of([0, 0, 0], background) >= contrast_of([255, 255, 255], background) ? "#000" : "#fff";
    }

    // Text on the bar needs the contrast of body text, and the mode colors are made for a badge. A role that fails against the bar's real background draws in the bar's own text color. When that fails too, it draws in black or white, whichever reads better. Read once per change of the look, not per render.
    // The strip draws the mode color as text on its inner sections, so it checks against that fill and not the bar's background.
    function apply_ink(mode_style, look) {
      const key = [mode_style, look, last_theme, last_look].join("|");
      if (key === last_ink) return;
      last_ink = key;
      for (const role of INK_ROLES) bar.style.removeProperty(`--dfx-ink-${role}`);
      if (mode_style === "badge" && look !== "strip") return;
      const style = win.getComputedStyle(bar);
      const background = look === "strip" ? rgb_of(style.getPropertyValue("--desertfox-selection")) : opaque_background_of(bar);
      if (!background || background[3] < 1) return;
      const fallback = ink_fallback(style, background, look);
      for (const role of INK_ROLES) {
        const own = style.getPropertyValue(`--desertfox-mode-${role}`);
        const color = rgb_of(own !== "" ? own : style.getPropertyValue("--desertfox-mode-normal"));
        if (color && contrast_of(color, background) < MIN_TEXT_CONTRAST) bar.style.setProperty(`--dfx-ink-${role}`, fallback);
      }
    }

    // The section a widget sits in on the strip: the mode and the tab place wear the mode color, everything else the selection color.
    const tone_of = (widget) => (widget.name === "mode" || widget.name === "tabs" ? "accent" : "inner");

    // One side of the strip: a run of widgets of one tone is one section, and a powerline arrow joins each section to the next one (or to the bar at the side's end). The left side points right and the right side points left.
    function draw_strip_side(widgets, side) {
      const sections = [];
      for (const widget of widgets) {
        const tone = tone_of(widget);
        if (sections.at(-1)?.tone === tone) sections.at(-1).widgets.push(widget);
        else sections.push({ tone, widgets: [widget] });
      }
      const arrow = (from, to) => {
        const node = el("span", "dfx-sep");
        node.setAttribute("aria-hidden", "true");
        node.setAttribute("data-from", from);
        node.setAttribute("data-to", to);
        node.setAttribute("data-dir", side === "left" ? "right" : "left");
        return node;
      };
      return sections.flatMap((section, at) => {
        const node = el("span", "dfx-seg");
        node.setAttribute("data-tone", section.tone);
        node.append(...section.widgets.map(draw_widget));
        const next = side === "left" ? sections[at + 1] : sections[at - 1];
        const separator = arrow(section.tone, next ? next.tone : "bar");
        return side === "left" ? [node, separator] : [separator, node];
      });
    }

    function draw_widget(widget) {
      const node = el("span", `dfx-widget dfx-${widget.name}`);
      if (widget.role) node.setAttribute("data-role", widget.role);
      if (widget.security) node.setAttribute("data-security", widget.security);
      if (widget.kind) node.setAttribute("data-kind", widget.kind);
      if (widget.title) node.setAttribute("title", widget.title);
      if (widget.name === "container") {
        const dot = el("span", "dfx-dot");
        dot.setAttribute("data-color", widget.color);
        const label = el("span");
        label.textContent = widget.text;
        node.append(dot, label);
      } else node.textContent = widget.text;
      return node;
    }

    // ---- The focus edge. It reads the chrome focus only: the focused element, its embedder chain and Firefox's own tab and sidebar state. It never reads a page.

    // The element of this window's document that holds `element`, found through the frames of this process (the sidebar panel, a docked toolbox).
    // MAX_FRAME_DEPTH only bounds the loop: a toolbox panel sits a few frames down, and a cycle must not spin.
    const MAX_FRAME_DEPTH = 8;
    function outer_of(element) {
      let outer = element;
      for (let depth = 0; outer && outer.ownerDocument !== doc && depth < MAX_FRAME_DEPTH; depth++) {
        const view = outer.ownerDocument?.defaultView;
        outer = view?.frameElement ?? view?.browsingContext?.embedderElement;
      }
      return outer?.ownerDocument === doc ? outer : undefined;
    }

    // The docked toolbox of the selected tab, if one is open.
    const docked_toolbox = () => win.gBrowser.getBrowserContainer?.(win.gBrowser.selectedBrowser)?.querySelector(".devtools-toolbox-iframe") ?? null;

    // { place, region } for the focus now, or undefined where no edge shows. The page has an edge only while the sidebar or a docked toolbox is open, so a lone page shows none. A pane of a split view has Firefox's own mark (a border on its container while it holds the focus), so it gets no second one.
    function focus_target() {
      const outer = outer_of(doc.commandDispatcher?.focusedElement);
      if (!outer) return undefined;
      // A sidebar that closed keeps the focus on its hidden browser for a moment, so the open state says whether it counts.
      const sidebar = outer.closest?.("#sidebar-box");
      if (sidebar) return win.SidebarController?.isOpen === true ? { place: "sidebar", region: sidebar } : undefined;
      const strip = outer.closest?.("#vertical-tabs");
      if (strip) return { place: "strip", region: strip };
      if (outer.classList?.contains("devtools-toolbox-iframe")) return docked_toolbox() === outer ? { place: "devtools", region: outer } : undefined;
      if (outer.localName === "browser" && win.gBrowser.getTabForBrowser(outer) && !win.gBrowser.activeSplitView) {
        const others_open = win.SidebarController?.isOpen === true || docked_toolbox() !== null;
        if (others_open) return { place: "page", region: outer };
      }
      return undefined;
    }

    // The elements that carry the attribute now, so a change takes it off exactly them.
    // Whether the root has a TextFox style, as the last read of apply_look saw it. The edge reuses it so a draw reads no style of its own.
    let has_textfox = false;
    let edge_marks = [];
    let edge_key = "";
    function clear_edge() {
      for (const node of edge_marks) node.removeAttribute(FOCUS_ATTRIBUTE);
      root.removeAttribute(FRAME_ATTRIBUTE);
      edge_marks = [];
      edge_key = "";
    }
    function update_edge(enabled) {
      const target = enabled ? focus_target() : undefined;
      if (!target) return clear_edge();
      const framed = has_textfox;
      const key = [target.place, framed].join("|");
      if (key === edge_key && edge_marks.includes(target.region) && edge_marks.length === 2) return;
      clear_edge();
      edge_key = key;
      edge_marks = [root, target.region];
      for (const node of edge_marks) node.setAttribute(FOCUS_ATTRIBUTE, target.place);
      if (framed) root.setAttribute(FRAME_ATTRIBUTE, "");
    }

    function render() {
      frame_pending = false;
      if (closed) return;
      try {
        state = current_state();
        if (!state) {
          clear_edge();
          bar.removeAttribute("data-on");
          root.style.setProperty(HEIGHT_TOKEN, "0px");
          last_model = "";
          return;
        }
        apply_theme(state.theme);
        apply_look(state.border);
        update_edge(state.focus_edge);
        bar.setAttribute("data-mode-style", state.mode_style);
        // Before the ink check, which reads the bar's computed colors under this look.
        bar.setAttribute("data-look", state.look);
        apply_ink(state.mode_style, state.look);
        const facts = facts_of(state);
        if (state.look === "strip") bar.setAttribute("data-mode-role", facts.mode_role);
        else bar.removeAttribute("data-mode-role");
        const [left_names, right_names] = facts.view.toast === undefined ? [state.left, state.right] : names_with_message(state.left, state.right);
        const [left, right] = fit(widgets_for(left_names, facts), widgets_for(right_names, facts), columns, state.look === "strip" ? STRIP_GAP_CHARS : GAP_CHARS);
        arm_expiry(facts.view.toast, facts.now);
        const model = JSON.stringify([left, right, state.look, facts.mode_role]);
        bar.setAttribute("data-on", "");
        if (model !== last_model) {
          last_model = model;
          left_side.replaceChildren(...(state.look === "strip" ? draw_strip_side(left, "left") : left.map(draw_widget)));
          right_side.replaceChildren(...(state.look === "strip" ? draw_strip_side(right, "right") : right.map(draw_widget)));
        }
        // The live region speaks a change of the mode and of the macro register only, not every key.
        const spoken = [left, right].flat().filter((widget) => widget.name === "mode" || widget.name === "recording" || widget.name === "message").map((widget) => widget.text).join(" ");
        if (spoken !== announced) {
          announced = spoken;
          live.textContent = spoken;
        }
      } catch (error) {
        log_once(`a draw failed, so the bar is off for this session: ${error}`);
        Services[BROKEN_FLAG] = true;
        bar.removeAttribute("data-on");
        root.style.setProperty(HEIGHT_TOKEN, "0px");
        try {
          sync_hello_flags();
        } catch (_) {
          // The next window that renders sees the broken flag and retracts it.
        }
      }
    }

    // The module hides a message at its end, so the extension needs no timer and a state that outlives a restart shows nothing stale.
    let expiry_timer = 0;
    let expiry_at = 0;
    function arm_expiry(toast, now) {
      if (toast?.until === expiry_at) return;
      if (expiry_timer) win.clearTimeout(expiry_timer);
      expiry_timer = 0;
      expiry_at = toast === undefined ? 0 : toast.until;
      if (toast === undefined) return;
      expiry_timer = win.setTimeout(() => {
        expiry_timer = 0;
        expiry_at = 0;
        schedule();
      }, Math.max(0, toast.until - now) + 5);
    }
    undo.push(() => win.clearTimeout(expiry_timer));

    function schedule() {
      if (frame_pending || closed) return;
      frame_pending = true;
      win.requestAnimationFrame(render);
    }

    // The width in characters and the height token. A resize is the one place that reads layout.
    const resizes = new win.ResizeObserver((entries) => {
      try {
        const entry = entries.at(-1);
        const box = entry?.borderBoxSize?.[0];
        const shown = bar.hasAttribute("data-on") && box && box.blockSize > 0;
        if (shown) {
          const style = win.getComputedStyle(bar);
          root.style.setProperty(HEIGHT_TOKEN, `${box.blockSize + parseFloat(style.marginTop || 0) + parseFloat(style.marginBottom || 0)}px`);
        } else root.style.setProperty(HEIGHT_TOKEN, "0px");
        const probe_width = probe.getBoundingClientRect().width;
        char_px = probe_width > 0 ? probe_width / 10 : char_px;
        const style = win.getComputedStyle(bar);
        const inner = (entry?.contentRect?.width ?? 0) - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0);
        const next = char_px > 0 && inner > 0 ? Math.floor(inner / char_px) : undefined;
        if (next !== columns) {
          columns = next;
          schedule();
        }
      } catch (error) {
        log_once(`a resize was not read: ${error}`);
      }
    });
    resizes.observe(bar);
    undo.push(() => resizes.disconnect());

    // ---- The hello: the bar says it is built, so DesertFox hides its corner badge. The core writes the hello and the bar only says whether its part runs.

    // The part is process-wide and the bar is per window, so it stays on while any live window has a bar. Each window marks itself and the count is read from the windows themselves. A set shared through the core would live in the first window's realm and die with it.
    function sync_hello_flags() {
      if (!core_on()) return;
      win.desertfox_statusbar_built = !closed;
      const built = [...Services.wm.getEnumerator("navigator:browser")].some((each) => !each.closed && each.desertfox_statusbar_built === true);
      const on = built && pref_on(BAR_PREF, true) && !broken();
      core().set_hello_flag("statusbar", on);
    }

    function on_storage(changes) {
      try {
        if (Object.hasOwn(changes, STATE_KEY)) schedule();
      } catch (error) {
        log_once(`a storage change was dropped after an error: ${error}`);
      }
    }

    function listen_to_extension() {
      const extension = extension_now();
      if (extension === extension_for_listening) return;
      stop_listening();
      extension_for_listening = extension;
      stop_listening = extension ? extensionStorageSession.registerListener(extension, on_storage) : () => undefined;
    }

    // Everything that can change what the bar is: a switch, the extension coming or going, the module being turned off.
    function refresh() {
      try {
        if (closed) return;
        listen_to_extension();
        sync_hello_flags();
        const running = can_run();
        if (running) load_frame_script();
        // A page that scrolled while the bar was off has no report of its own to send, so the tabs are asked again.
        if (running && !was_running) Services.mm.broadcastAsyncMessage("desertfox-statusbar:report-now");
        // A tab focused before the bar started has sent no field report the bar saw.
        if (running && !was_running) Services.mm.broadcastAsyncMessage(FIELD_REPORT_NOW);
        was_running = running;
        schedule();
      } catch (error) {
        log_once(`the switch change failed: ${error}`);
      }
    }

    // ---- Wiring. Each registration is undone at unload, and a start that fails halfway undoes what it did.

    undo.push(() => stop_listening());
    // Only a change in this window redraws it. module_pending gives no payload, so the draw reads it again.
    undo.push(core().watch_pending((changed) => (changed === undefined || changed === win) && schedule()));
    Services.mm.addMessageListener(SCROLL_MESSAGE, on_scroll_message);
    undo.push(() => Services.mm.removeMessageListener(SCROLL_MESSAGE, on_scroll_message));
    Services.mm.addMessageListener(FIELD_MESSAGE, on_field_message);
    undo.push(() => Services.mm.removeMessageListener(FIELD_MESSAGE, on_field_message));
    if (typeof win.MutationObserver === "function" && doc.documentElement) {
      const layers = new win.MutationObserver(schedule);
      layers.observe(doc.documentElement, { childList: true });
      undo.push(() => layers.disconnect());
    }
    // The commands feature marks a tab's mode on its <browser>, so a change of the attribute draws.
    const tab_panels = win.gBrowser.tabpanels;
    if (typeof win.MutationObserver === "function" && tab_panels) {
      const modes = new win.MutationObserver(schedule);
      modes.observe(tab_panels, { attributes: true, subtree: true, attributeFilter: [MODULE_MODE_ATTRIBUTE, MODULE_DOCUMENT_ATTRIBUTE, MODULE_MEDIA_ATTRIBUTE, MODULE_GRAB_ATTRIBUTE] });
      undo.push(() => modes.disconnect());
    }
    // The focus edge follows focus changes, which only ask for a draw. activate covers a window that comes back to the front.
    const edge_sheet_uri = "data:text/css;charset=utf-8," + encodeURIComponent(EDGE_CSS);
    win.windowUtils.loadSheetUsingURIString(edge_sheet_uri, win.windowUtils.USER_SHEET);
    undo.push(() => win.windowUtils.removeSheetUsingURIString(edge_sheet_uri, win.windowUtils.USER_SHEET));
    for (const type of ["focusin", "activate"]) {
      win.addEventListener(type, schedule, true);
      undo.push(() => win.removeEventListener(type, schedule, true));
    }
    undo.push(clear_edge);
    // A sidebar or a toolbox that closes moves the focus with no focus event of its own, so the sidebar's visibility and the tab panels' children ask for a draw too.
    if (typeof win.MutationObserver === "function") {
      const regions = new win.MutationObserver(schedule);
      const sidebar_box = doc.getElementById("sidebar-box");
      if (sidebar_box) regions.observe(sidebar_box, { attributes: true, attributeFilter: ["hidden", "collapsed"] });
      // The vim field feature marks the mode of a search box session on the sidebar's <browser>.
      const sidebar_browser = win.SidebarController?.browser;
      if (sidebar_browser) regions.observe(sidebar_browser, { attributes: true, attributeFilter: [VIM_FIELD_ATTRIBUTE] });
      if (tab_panels) regions.observe(tab_panels, { childList: true, subtree: true });
      undo.push(() => regions.disconnect());
    }
    const tab_events = ["TabSelect", "TabOpen", "TabClose", "TabMove", "TabAttrModified", "TabShow", "TabHide", "SSTabRestoring"];
    for (const type of tab_events) {
      win.gBrowser.tabContainer.addEventListener(type, schedule);
      undo.push(() => win.gBrowser.tabContainer.removeEventListener(type, schedule));
    }
    const progress = {
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onLocationChange: schedule,
      onSecurityChange: schedule,
    };
    win.gBrowser.addProgressListener(progress);
    undo.push(() => win.gBrowser.removeProgressListener(progress));
    for (const name of [ENABLED_PREF, BAR_PREF]) {
      Services.prefs.addObserver(name, refresh);
      undo.push(() => Services.prefs.removeObserver(name, refresh));
    }
    const on_extension = (_name, extension) => extension?.id === EXTENSION_ID && refresh();
    Management.on("ready", on_extension);
    undo.push(() => Management.off("ready", on_extension));
    Management.on("shutdown", on_extension);
    undo.push(() => Management.off("shutdown", on_extension));
    // A Firefox theme change moves the colors the bar reads, so the look is read again.
    const on_theme = () => {
      last_look = "";
      last_ink = "";
      schedule();
    };
    color_scheme.addEventListener("change", on_theme);
    undo.push(() => color_scheme.removeEventListener("change", on_theme));
    try {
      Services.obs.addObserver(on_theme, "lightweight-theme-styling-update");
      undo.push(() => Services.obs.removeObserver(on_theme, "lightweight-theme-styling-update"));
    } catch (_) {
      // Without the topic the look is read at start and on a scheme change.
    }

    const unload = () => {
      closed = true;
      stop_listening();
      try {
        sync_hello_flags();
      } catch (_) {
        // The core is going away with the window.
      }
      for (const step of undo.splice(0).reverse()) {
        try {
          step();
        } catch (_) {
          // The window is going away.
        }
      }
    };
    win.addEventListener("unload", unload, { once: true });
    undo.push(() => win.removeEventListener("unload", unload));

    refresh();
  }
})(this);
