// DesertFox browser module, the content hints route: hints on pages in a content process that no content script reaches, the hosts of Firefox's restricted list (extensions.webextensions.restrictedDomains) and Firefox's start pages (about:privatebrowsing, about:home, about:newtab), about:protections, about:certificate and about:logins, all in the privilegedabout process, and its error pages (about:neterror, about:certerror, about:httpsonlyerror, about:blocked in a web process).
// Chrome hints (desertfox-chrome-hints.js) run the session there as on its own pages: the start token, the spelled label, the window layer, the Enter of a grant and the key hold. This file lends them the page rule and the transport through the core's `share_content_pages`.
//
// The trust rule: the frame script below collects the page's targets and keeps them in its own map. It sends chrome only an id, a box, a flag mask and a short text per target, and for a link action one link address.
// The text is what text mode (`/`) matches: the target's shown text or name, cut and stripped of control and format characters, and never a field's own text.
// Chrome draws the labels in its own layer, clipped to the tab's content area, and never clicks. Every click and focus runs in the frame script on an element it collected, after it checks the element again.
// A target that waits for Enter runs only with `confirmed: true`, which chrome hints send only from the user's own Enter.
//
// The page list (CONTENT_PAGES, and its copy in the frame script) holds one row per kind of page. A row names how chrome knows the page and, in the frame script, what acts on a pick at once and what the page allows at all.
// about:logins lists saved passwords. Its row in the frame script takes two actions only, labels no password field and sends the text of few elements.

(function desertfox_browser_module_content_hints(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the content hints feature failed to load: ${error}`);
    }
    return;
  }
  if (typeof core.share_content_pages !== "function") return core.log_once("the core cannot lend a content page route, so the content hints feature stays off");
  define(core);

  function define(core) {
    const MESSAGE_PREFIX = "desertfox-browser-module:content-hints-";
    // Read at each check, never copied: policy can add hosts, and no code here writes it.
    const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
    // MAX_TARGETS of chrome hints.
    const MAX_TARGETS = 400;
    const MIN_SIDE_PX = 4;
    const REPLY_MS = 1500;
    // The attribute the media feature sets on the tab's <browser> for the document its mode runs in (MODE_ATTRIBUTE of sources/media.js).
    const MEDIA_MODE_ATTRIBUTE = "desertfox-module-media";
    const MAX_REPLY_BYTES = 65536;
    // The copy of `ht` comes back in a pick's reply, up to MAX_COPY_BYTES of text. JSON writes a control character in six bytes, so this bounds the reply of a pick only.
    const MAX_COPY_BYTES = 65536;
    const MAX_PICKED_REPLY_BYTES = 6 * MAX_COPY_BYTES + 1024;
    // The picture copy of `ht` comes back as the base64 of a PNG of at most 8 MB. Base64 is one byte per character in JSON.
    const MAX_IMAGE_BASE64_CHARS = Math.ceil((8 * 1024 * 1024) / 3) * 4;
    const MAX_IMAGE_REPLY_BYTES = MAX_IMAGE_BASE64_CHARS + 1024;
    const MAX_ADDRESS_CHARS = 4096;
    const MAX_PIXEL_RATIO = 16;
    // The flag mask of a target row. The frame script sets the same bits.
    const GRANTS_BIT = 1;
    const ALL_BITS = 7;
    // A frame script error names one of these. The text the user reads is chrome's own.
    const COLLECT_ERRORS = { not_here: "Hints do not run on this page", login_form: "Hints do not run on this page", changed: "The page changed", nothing: "Nothing to hint here" };
    const PICK_ERRORS = { gone: "The hint's target is gone", moved: "The hint's target moved", changed: "The hint's target changed", needs_enter: "Type the hint key to pick this", no_link: "The link has no web address", nothing_to_copy: "There is nothing to copy", password: "This target holds a password field", image_not_loaded: "The image is not loaded", image_tainted: "The image is from another site, so it cannot be copied", image_too_large: "The image is too large to copy", image_failed: "Could not copy", play_refused: "The player refused to play", drag_refused: "The page refused the drag" };
    const PAGE_CHANGED = "The page changed";
    const NO_ANSWER = "The page did not answer";
    // The browser element fires it once its page moved to another process.
    const PROCESS_CHANGE_EVENT = "DidChangeBrowserRemoteness";
    const LINKS_NOT_HERE = "Links cannot be read on this page";

    const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
    const json_bytes = (value) => {
      try {
        return new TextEncoder().encode(JSON.stringify(value)).length;
      } catch (_) {
        return Infinity;
      }
    };
    const own = (table, key) => (typeof key === "string" && Object.hasOwn(table, key) ? table[key] : undefined);

    // ---- The page rule.

    function listed_hosts() {
      let text = "";
      try {
        text = Services.prefs.getStringPref(RESTRICTED_PREF, "");
      } catch (_) {
        return new Set();
      }
      return new Set(text.split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));
    }
    // Account and Sync pages: sign-in, passwords, recovery keys, and a WebChannel through which a click can change the browser's own state. They match by suffix, so a new account host stays out too.
    const EXCLUDED_DOMAINS = ["accounts.firefox.com", "services.mozilla.com"];
    const excluded_host = (host) => EXCLUDED_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
    // Web content processes: Firefox puts addons.mozilla.org and accounts.firefox.com in "privilegedmozilla". Never privilegedabout, an extension's process or file.
    const web_process = (type) => typeof type === "string" && (type === "web" || type === "privilegedmozilla" || /^web[A-Za-z+]*=/.test(type));

    // The host of the tab's shown page, when it is a web page in a web content process, else undefined.
    function web_host(browser) {
      if (browser?.isRemoteBrowser !== true || !web_process(browser.remoteType)) return undefined;
      const principal = browser.browsingContext?.currentWindowGlobal?.documentPrincipal;
      if (principal?.isContentPrincipal !== true || principal.addonId || !(principal.schemeIs("http") || principal.schemeIs("https"))) return undefined;
      return String(principal.asciiHost).toLowerCase();
    }

    // Firefox's start pages, about:protections, about:certificate, about:logins, about:studies and about:translations run in the privilegedabout process. In a normal window DesertFox's own new tab page replaces about:newtab and runs in the extension's process, so its remote type keeps it off this row and the content script alone labels it.
    const PRIVILEGED_PAGES = ["privatebrowsing", "home", "newtab", "protections", "certificate", "logins", "studies", "translations"];
    const PRIVILEGED_ADDRESS = /^about:(privatebrowsing|home|newtab|protections|certificate|logins|studies|translations)(?:[?#]|$)/i;
    const PRIVILEGED_PROCESS = "privilegedabout";
    function privileged_page_of(browser) {
      if (browser?.isRemoteBrowser !== true || browser.remoteType !== PRIVILEGED_PROCESS) return undefined;
      const global = browser.browsingContext?.currentWindowGlobal;
      if (!global?.documentPrincipal || global.documentPrincipal.addonId) return undefined;
      return PRIVILEGED_ADDRESS.exec(String(global.documentURI?.spec ?? ""))?.[1]?.toLowerCase();
    }
    const privileged_row = (name) => ({ kind: name, kind_of: (browser) => (privileged_page_of(browser) === name ? name : undefined) });

    // Firefox's error pages run in the web process of the failed site (remote type `webIsolated=<origin>`), so the process alone names no error page: any web page has that type. The page is one only when its own principal is a content principal with the about: scheme and no add-on, and its document's address is one of these names. A web page's principal has the http or https scheme and so never passes. The tab's address stays the failed site's, so only the document's address says which page this is.
    const ERROR_ADDRESS = /^about:(?:neterror|certerror|httpsonlyerror|blocked)\?/i;
    function error_page_of(browser) {
      if (browser?.isRemoteBrowser !== true || !web_process(browser.remoteType)) return false;
      const global = browser.browsingContext?.currentWindowGlobal;
      const principal = global?.documentPrincipal;
      if (principal?.isContentPrincipal !== true || principal.isSystemPrincipal || principal.addonId || !principal.schemeIs("about")) return false;
      return ERROR_ADDRESS.test(String(global.documentURI?.spec ?? ""));
    }

    // `kind_of(browser)`: the row's kind for a page it labels, EXCLUDED for a page of it the route never labels, else undefined.
    const EXCLUDED = "excluded";
    const CONTENT_PAGES = [
      {
        // Firefox matches its restricted hosts whatever the scheme, so http counts too.
        kind: "restricted",
        kind_of(browser) {
          const host = web_host(browser);
          if (host === undefined || !listed_hosts().has(host)) return undefined;
          return excluded_host(host) ? EXCLUDED : "restricted";
        },
      },
      ...PRIVILEGED_PAGES.map(privileged_row),
      { kind: "error_page", kind_of: (browser) => (error_page_of(browser) ? "error_page" : undefined) },
    ];
    function page_kind(browser) {
      for (const row of CONTENT_PAGES) {
        const kind = row.kind_of(browser);
        if (kind !== undefined) return kind;
      }
      return undefined;
    }
    const labels = (browser) => {
      const kind = page_kind(browser);
      return kind === EXCLUDED ? undefined : kind;
    };
    const refuses = (browser) => page_kind(browser) === EXCLUDED;

    // ---- The transport.

    let next_request = 1;
    // Per request id: the browser and document it went to, the reply name it waits for, and its end.
    const awaiting = new Map();
    // Per collect request id, while its session is open in the frame script: what hears the frame script say the page went.
    const open_sessions = new Map();

    function ask(browser, inner, name, fields, expects) {
      const req = next_request++;
      const reply = new Promise((resolve) => {
        const timer = setTimeout(() => settle(undefined), REPLY_MS);
        const settle = (data) => {
          if (!awaiting.delete(req)) return;
          clearTimeout(timer);
          resolve(data);
        };
        awaiting.set(req, { browser, inner, expects, settle });
        if (!send_to(browser, name, { req, inner, ...fields })) settle(undefined);
      });
      return { req, reply };
    }

    function send_to(browser, name, data) {
      try {
        browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + name, data);
        return true;
      } catch (_) {
        return false;
      }
    }

    const listeners = [];
    function on(name, handler) {
      const listener = (message) => {
        try {
          if (is_record(message.data)) handler(message.target, message.data);
        } catch (error) {
          core.log_once(`a content hints message was dropped after an error: ${error}`);
        }
      };
      Services.mm.addMessageListener(MESSAGE_PREFIX + name, listener);
      listeners.push([MESSAGE_PREFIX + name, listener]);
    }

    // A reply counts only from the browser asked, for the document asked about, still shown there. A reply too big settles as no reply.
    for (const expects of ["targets", "picked", "linked"]) {
      on(expects, (browser, data) => {
        const asked = awaiting.get(data.req);
        if (!asked || asked.expects !== expects || asked.browser !== browser || data.inner !== asked.inner || browser.innerWindowID !== asked.inner) return;
        const limit = expects !== "picked" ? MAX_REPLY_BYTES : typeof data.png === "string" ? MAX_IMAGE_REPLY_BYTES : MAX_PICKED_REPLY_BYTES;
        asked.settle(json_bytes(data) > limit ? undefined : data);
      });
    }

    on("gone", (browser, { session, inner }) => {
      const open = open_sessions.get(session);
      if (!open || open.browser !== browser || open.inner !== inner) return;
      for (const heard of [...open.gone]) heard();
    });

    // The frame script's rows as targets in the window's own pixels, each clipped to the tab's content area. One bad row drops the whole reply. A row whose center falls outside the area is left out.
    // `texts` sits beside the rows, one text or null each. Chrome hints clean each text again. A list that does not fit the rows leaves every target without a text.
    // `first` is the frame script's count of leading rows, the controls of a woken media player. A count that is no whole number from 0 to the row count leads nothing.
    function mapped_targets(win, browser, { dpr, rows, texts, first }) {
      if (!Array.isArray(rows) || rows.length > MAX_TARGETS || typeof dpr !== "number" || !(dpr > 0 && dpr <= MAX_PIXEL_RATIO)) return undefined;
      const area = browser.getBoundingClientRect();
      const scale = dpr / (win.devicePixelRatio || 1);
      // A box the frame script clipped to its viewport is at most the viewport, with a pixel for rounding.
      const max_width = area.width / scale + 1;
      const max_height = area.height / scale + 1;
      const seen = new Set();
      const targets = [];
      const texts_fit = Array.isArray(texts) && texts.length === rows.length;
      const leading = Number.isSafeInteger(first) && first >= 0 && first <= rows.length ? first : 0;
      for (const [index, row] of rows.entries()) {
        if (!Array.isArray(row) || row.length !== 6 || !row.every(Number.isFinite)) return undefined;
        const [id, left, top, width, height, flags] = row;
        if (!Number.isSafeInteger(id) || seen.has(id) || !Number.isInteger(flags) || flags < 0 || flags > ALL_BITS) return undefined;
        if (width < MIN_SIDE_PX || height < MIN_SIDE_PX || width > max_width || height > max_height) return undefined;
        seen.add(id);
        const box = { left: area.left + left * scale, top: area.top + top * scale, width: width * scale, height: height * scale };
        const center_x = box.left + box.width / 2;
        const center_y = box.top + box.height / 2;
        if (center_x < area.left || center_x > area.left + area.width || center_y < area.top || center_y > area.top + area.height) continue;
        const clipped_left = Math.max(box.left, area.left);
        const clipped_top = Math.max(box.top, area.top);
        const clipped = { left: clipped_left, top: clipped_top, width: Math.min(box.left + box.width, area.left + area.width) - clipped_left, height: Math.min(box.top + box.height, area.top + area.height) - clipped_top };
        const text = texts_fit && typeof texts[index] === "string" ? texts[index] : undefined;
        targets.push({ remote_id: id, box: clipped, grants: (flags & GRANTS_BIT) !== 0, place: "window", text, ...(index < leading && { lead: true }) });
      }
      return targets;
    }

    // The one string a frame script sends: a link's address, which a new tab opens or a copy takes. Only http and https, of a bounded length, with no blank or control character.
    // Lent on the route too: item mode's frame script sends the addresses of a range's rows.
    function web_address(text) {
      if (typeof text !== "string" || text.length > MAX_ADDRESS_CHARS || !/^https?:\/\/[^\s\p{Cc}\p{Cf}]+$/iu.test(text)) return undefined;
      try {
        const uri = Services.io.newURI(text);
        return uri.schemeIs("http") || uri.schemeIs("https") ? uri.spec : undefined;
      } catch (_) {
        return undefined;
      }
    }

    // The element reference of an inspect pick, rebuilt with the two fields `ContentDOMReference.get` makes, so nothing else the page could shape passes on.
    const reference_of = (ref) => (typeof ref === "object" && ref !== null && Number.isSafeInteger(ref.browsingContextId) && typeof ref.id === "number" && Number.isFinite(ref.id) ? { ok: true, ref: { browsingContextId: ref.browsingContextId, id: ref.id } } : { ok: false, error: PICK_ERRORS.gone });
    function checked_pick(data) {
      if (!data) return { ok: false, error: PAGE_CHANGED };
      if (data.ok !== true) return { ok: false, error: own(PICK_ERRORS, data.error) ?? "The pick failed" };
      // A grab's drop answers only whether the page took it.
      if (data.dropped !== undefined) return typeof data.dropped === "boolean" ? { ok: true, dropped: data.dropped } : { ok: false, error: "The pick failed" };
      if (data.png !== undefined) return typeof data.png === "string" && data.png.length <= MAX_IMAGE_BASE64_CHARS && /^[A-Za-z0-9+/]+={0,2}$/.test(data.png) ? { ok: true, png: data.png } : { ok: false, error: PICK_ERRORS.image_failed };
      if (data.text !== undefined) return typeof data.text === "string" && data.text !== "" && new TextEncoder().encode(data.text).length <= MAX_COPY_BYTES ? { ok: true, text: data.text } : { ok: false, error: PICK_ERRORS.nothing_to_copy };
      if (data.href !== undefined) {
        const href = web_address(data.href);
        return href ? { ok: true, href } : { ok: false, error: PICK_ERRORS.no_link };
      }
      return data.ref === undefined ? { ok: true } : reference_of(data.ref);
    }

    // A collect's answer as targets, or an error the user reads.
    function answered_targets(win, browser, inner, data) {
      if (data.error !== undefined) return { error: own(COLLECT_ERRORS, data.error) ?? PAGE_CHANGED };
      const targets = browser.innerWindowID === inner ? mapped_targets(win, browser, data) : undefined;
      if (!targets) return { error: PAGE_CHANGED };
      return targets.length === 0 ? { error: COLLECT_ERRORS.nothing } : { targets };
    }

    // The chrome end of one session in the frame script. `confirmed` goes as true only when the caller passes true itself: chrome hints do so only from the user's Enter.
    // `read` is the target's `remote_read`: a pick names the read whose label the user typed, so the frame script checks the element against that read.
    function remote_session(browser, inner, session) {
      const open = { browser, inner, gone: new Set() };
      open_sessions.set(session, open);
      // A load that moves the tab to another process can take the frame script away before its word that the page went.
      const on_process_change = () => {
        for (const heard of [...open.gone]) heard();
      };
      browser.addEventListener(PROCESS_CHANGE_EVENT, on_process_change);
      let cleared = false;
      return {
        pick(id, confirmed, read) {
          if (cleared || browser.innerWindowID !== inner) return Promise.resolve({ ok: false, error: PAGE_CHANGED });
          return ask(browser, inner, "pick", { session, id, confirmed: confirmed === true, ...(read !== undefined && { read }) }, "picked").reply.then(checked_pick);
        },
        // The session's targets now, or an error as a collect gives. `shows` is the read whose labels show: the frame script keeps it beside the new one, since a key can still drop the new one.
        // `unanswered`: the page is busy or hung, so nothing says it went.
        async collect_again(win, shows) {
          const { req, reply } = ask(browser, inner, "recollect", { session, ...(shows !== undefined && { shows }) }, "targets");
          const data = await reply;
          if (!data) return { error: NO_ANSWER, unanswered: true };
          const { targets, error } = answered_targets(win, browser, inner, data);
          if (error === COLLECT_ERRORS.nothing) return { targets: [] };
          if (error !== undefined) return { error };
          return { targets: targets.map((target) => ({ ...target, remote_read: req })) };
        },
        // Sent after a pick, which the frame script then has already run, as messages to one tab keep their order.
        clear() {
          if (cleared) return;
          cleared = true;
          open_sessions.delete(session);
          browser.removeEventListener(PROCESS_CHANGE_EVENT, on_process_change);
          send_to(browser, "clear", { inner, session });
        },
        on_gone(heard) {
          open.gone.add(heard);
          return () => open.gone.delete(heard);
        },
      };
    }

    // The targets of the tab's page for `action`, and the session they belong to, or an error the user reads.
    // `options`: the filter (`links` or `images`) and whether the session stays after a pick, from the extension's `page_hints.collect`.
    async function collect(win, browser, action, options = {}) {
      const kind = labels(browser);
      if (kind === undefined) return { error: COLLECT_ERRORS.not_here };
      const inner = browser.innerWindowID;
      // The media mode of this document asks the frame script to wake the player. The script also needs the media frame script's routes, so it can answer that it did not.
      const wake = browser.getAttribute(MEDIA_MODE_ATTRIBUTE) === String(inner);
      const { req, reply } = ask(browser, inner, "collect", { kind, action, ...(wake && { wake: true }), ...(options.filter !== undefined && { filter: options.filter }), ...(options.rapid === true && { rapid: true }) }, "targets");
      const data = await reply;
      const drop = (error) => {
        send_to(browser, "clear", { inner, session: req });
        return { error };
      };
      if (!data) return drop(PAGE_CHANGED);
      const { targets, error } = answered_targets(win, browser, inner, data);
      // The frame script keeps a woken start with no target open. The parent decides whether it waits for the late read.
      const woken = data.woken === true;
      if (error !== undefined && !(woken && error === COLLECT_ERRORS.nothing)) return drop(error);
      return { targets: targets ?? [], remote: remote_session(browser, inner, req), woken };
    }

    // The PDF viewer and Reader View run no hint row, so the route never labels them. The links read asks the frame script of such a tab anyway, and the frame script checks the principal itself.
    function viewer_kind(browser) {
      if (String(browser.currentURI?.spec ?? "").startsWith("about:reader?")) return "reader";
      return browser.documentContentType === "application/pdf" ? "pdf" : undefined;
    }

    // The links of the tab's page as raw [address, text] pairs, for the page links feature, which caps and checks them again. A page the route never labels, and that is no PDF or Reader View page, gives an error the user reads.
    async function links(browser, scope) {
      const kind = viewer_kind(browser) ?? labels(browser);
      if (kind === undefined) return { ok: false, error: LINKS_NOT_HERE };
      const inner = browser.innerWindowID;
      const { reply } = ask(browser, inner, "links", { kind, scope }, "linked");
      const data = await reply;
      if (data?.error === "not_here") return { ok: false, error: LINKS_NOT_HERE };
      if (!data || data.error !== undefined || !Array.isArray(data.pairs) || browser.innerWindowID !== inner) return { ok: false, error: PAGE_CHANGED };
      return { ok: true, pairs: data.pairs };
    }

    core.on_shut_down(() => {
      for (const [name, listener] of listeners.splice(0)) Services.mm.removeMessageListener(name, listener);
      for (const asked of [...awaiting.values()]) asked.settle(undefined);
      for (const [session, open] of [...open_sessions]) send_to(open.browser, "clear", { inner: open.inner, session });
      open_sessions.clear();
    });

    core.share_content_pages({ labels, refuses, collect, links, excluded_host, web_address });
    core.add_frame_script(content_hints_frame_script);
  }

  // Runs in each tab, in the tab's process. It does nothing until chrome asks, and checks its own document at every request.
  function content_hints_frame_script() {
    const MESSAGE_PREFIX = "desertfox-browser-module:content-hints-";
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
    const MAX_TARGETS = 400;
    const MIN_SIDE_PX = 4;
    // A target that moved further than this since it was collected is not picked: the label no longer marks it.
    const MOVED_PX = 2;
    // A session nobody picks from or clears ends after this, so no element stays held. Chrome hears of it as of a page that went.
    const IDLE_MS = 30000;
    const GRANTS_BIT = 1;
    const FIELD_BIT = 2;
    const LINK_BIT = 4;
    const CANDIDATES = "a, area, button, input, select, textarea, summary, [role], [contenteditable]";
    const ROLES = new Set(["button", "link", "checkbox", "switch", "menuitem", "menuitemcheckbox", "menuitemradio", "radio", "tab", "option", "combobox", "textbox"]);
    const TEXT_INPUT = /^(?:text|search|email|url|tel|number|date|datetime-local|month|week|time)$/;
    // CHROME_HINT_TEXT_CHARS of the protocol, and a bound on all the texts of a reply, so the reply stays under chrome's MAX_REPLY_BYTES: a UTF-16 unit takes at most 3 bytes of UTF-8, so these take at most 24 KB.
    const MAX_TEXT_CHARS = 64;
    const MAX_TEXTS_CHARS = 8192;
    const { setTimeout, clearTimeout, setInterval, clearInterval } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");

    const module_on = () => {
      try {
        return Services.prefs.getBoolPref(ENABLED_PREF, false);
      } catch (_) {
        return false;
      }
    };

    // A tab that loaded this script twice clicks a pick once: the copy its tab loaded last answers. The global is shared by every tab of the process, so the copies are kept by the tab's own message manager.
    // A parent-process tab has no message manager while its frame scripts load, so a copy loaded then files no key and answers nothing. Chrome asks only a remote browser, so no answer is lost, and the page rules below are still filed.
    const this_tab = docShell.messageManager;
    const this_copy = {};
    const last_copies = (globalThis.desertfox_content_hints_copies ??= new WeakMap());
    if (this_tab) last_copies.set(this_tab, this_copy);
    const listen = (name, heard) => addMessageListener(MESSAGE_PREFIX + name, (message) => last_copies.get(this_tab) === this_copy && heard(message));

    // The chrome rule again, on this process's own view of the document. The two copies must agree: test/browser_module/content_hints.test.ts runs both on one table.
    function listed_hosts() {
      let text = "";
      try {
        text = Services.prefs.getStringPref(RESTRICTED_PREF, "");
      } catch (_) {
        return new Set();
      }
      return new Set(text.split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));
    }
    const EXCLUDED_DOMAINS = ["accounts.firefox.com", "services.mozilla.com"];
    const excluded_host = (host) => EXCLUDED_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
    const web_process = (type) => typeof type === "string" && (type === "web" || type === "privilegedmozilla" || /^web[A-Za-z+]*=/.test(type));
    function restricted_page(doc) {
      const principal = doc?.nodePrincipal;
      if (principal?.isContentPrincipal !== true || principal.addonId || !(principal.schemeIs("http") || principal.schemeIs("https")) || !web_process(Services.appinfo.remoteType)) return false;
      const host = String(principal.asciiHost).toLowerCase();
      return listed_hosts().has(host) && !excluded_host(host);
    }

    const shadow_of = (element) => element?.openOrClosedShadowRoot ?? element?.shadowRoot ?? null;
    function deep_all(root, selector) {
      const found = [...root.querySelectorAll(selector)];
      for (const element of root.querySelectorAll("*")) {
        const shadow = shadow_of(element);
        if (shadow) found.push(...deep_all(shadow, selector));
      }
      return found;
    }

    // A select counts as core.is_field counts it: a pick focuses it, and the user chooses with the keys.
    const text_field = (element) => element.isContentEditable === true || element.localName === "textarea" || element.localName === "select" || (element.localName === "input" && TEXT_INPUT.test(element.type || "text"));
    const web_href = (element) => ((element.localName === "a" || element.localName === "area") && typeof element.href === "string" && /^https?:\/\/\S+$/i.test(element.href) ? element.href : undefined);
    // A link that only goes to another page: no download, no add-on file, no button dressed as a link and nothing a form sends.
    function plain_link(element) {
      if (web_href(element) === undefined || element.hasAttribute("download") || (element.getAttribute("role") ?? "link") !== "link" || element.closest("form")) return false;
      const path = String(element.pathname ?? "");
      return !/\.xpi$/i.test(path) && !/\/downloads\//i.test(path);
    }

    // The pages of the privilegedabout process again, on this process's own view: the process and the document's own address.
    const PRIVILEGED_ADDRESS = /^about:(privatebrowsing|home|newtab|protections|certificate|logins|studies|translations)(?:[?#]|$)/i;
    const privileged_page = (name) => (doc) => Services.appinfo.remoteType === "privilegedabout" && !doc?.nodePrincipal?.addonId && PRIVILEGED_ADDRESS.exec(String(doc?.documentURI ?? ""))?.[1]?.toLowerCase() === name;
    // The error pages again, on this process's own view: a web process, an about: content principal and the document's own address. The buttons are `moz-button` elements, each a button in a shadow root, and `deep_all` reaches them.
    const ERROR_ADDRESS = /^about:(?:neterror|certerror|httpsonlyerror|blocked)\?/i;
    function error_page(doc) {
      const principal = doc?.nodePrincipal;
      if (principal?.isContentPrincipal !== true || principal.isSystemPrincipal || principal.addonId || !principal.schemeIs("about") || !web_process(Services.appinfo.remoteType)) return false;
      return ERROR_ADDRESS.test(String(doc.documentURI ?? ""));
    }
    // The search box of a start page is a button that hands the typing to the address bar.
    const search_handoff = (element) => element.localName === "button" && String(element.getAttribute("class") ?? "").split(/\s+/).includes("search-handoff-button");
    const start_acts_at_once = (element) => plain_link(element) || text_field(element) || search_handoff(element);

    // Firefox's Export button does nothing itself. The download link inside it does, and gets its own label.
    const certificate_export_button = (element) => element.localName === "button" && element.classList.contains("export");

    // about:logins: the saved logins list and one login's details.
    const login_row = (element) => element.localName === "li" && element.getAttribute("role") === "option";
    // The page finds the login by the element around the row's own host, so a click on the row itself selects nothing.
    const login_click_target = (element) => (login_row(element) ? element.getRootNode().host?.getRootNode().host : undefined) ?? element;
    const login_filter = (element) => element.localName === "input" && element.classList.contains("filter");
    // The page shows a revealed password in a text field, and a focus of the masked field reveals it in edit mode, so neither gets a label, whatever type the page gives it.
    const login_password = (element) => element.localName === "input" && (element.type === "password" || element.getAttribute("name") === "password" || element.classList.contains("password-display"));
    // A row's site and username are attributes of its host: the visible text is slotted, so innerText is empty. A button's text is Firefox's own, except on the account button, which shows an email address.
    function login_texts(element) {
      if (login_row(element)) {
        const { host } = element.getRootNode();
        return [[host?.getAttribute("title"), host?.getAttribute("username")].filter(Boolean).join(" ")];
      }
      if ((element.localName === "a" && element.getAttribute("name") === "origin") || (element.localName === "button" && !element.classList.contains("fxaccounts-avatar-button"))) return shown_texts(element);
      return element.localName === "input" ? name_texts(element) : [];
    }

    // Per kind of page: what a pick runs at once. Everything else waits for the user's Enter, so a control a later redesign adds waits too.
    // The other fields narrow a page. `actions` is all it runs, so an action added later is refused there. `never` is what gets no label. `click_target` is what a click of a target goes to. `texts` is all the text it sends. `no_links` keeps the links read out. `permits_password_inputs` labels it although it holds one.
    const CONTENT_PAGES = {
      restricted: { matches: restricted_page, acts_at_once: (element) => plain_link(element) || text_field(element) },
      privatebrowsing: { matches: privileged_page("privatebrowsing"), acts_at_once: start_acts_at_once },
      home: { matches: privileged_page("home"), acts_at_once: start_acts_at_once },
      newtab: { matches: privileged_page("newtab"), acts_at_once: start_acts_at_once },
      protections: { matches: privileged_page("protections"), acts_at_once: plain_link, no_links: true },
      certificate: { matches: privileged_page("certificate"), acts_at_once: (element) => element.getAttribute("role") === "tab", never: certificate_export_button, no_links: true },
      logins: { matches: privileged_page("logins"), acts_at_once: (element) => login_row(element) || login_filter(element), actions: ["follow", "focus"], never: login_password, click_target: login_click_target, texts: login_texts, no_links: true, permits_password_inputs: true },
      // about:studies: Remove and the opt-in button wait. about:translations: a link and a text field or select act at once, and the copy, swap, clear and unblock buttons wait. Neither sends the text of what the user typed or the page lists.
      studies: { matches: privileged_page("studies"), acts_at_once: plain_link, no_links: true },
      translations: { matches: privileged_page("translations"), acts_at_once: (element) => plain_link(element) || text_field(element), no_links: true },
      // Only a plain link acts at once. Try Again, Go Back, Advanced, Accept the Risk and Continue to HTTP Site all wait for Enter.
      error_page: { matches: error_page, acts_at_once: plain_link },
    };

    // The text text mode matches, as chrome hints read it in their own process: the shown text, else the name. A field's own text is what the user typed, so a field has only its name.
    const name_texts = (element) => [element.getAttribute("aria-label"), element.getAttribute("title"), element.getAttribute("placeholder")];
    const shown_texts = (element) => [...(text_field(element) ? [] : [element.innerText ?? element.textContent, ["button", "submit", "reset"].includes(element.type) ? element.value : undefined]), ...name_texts(element)];
    function text_of(element, page) {
      for (const raw of (page.texts ?? shown_texts)(element)) {
        if (typeof raw !== "string") continue;
        const text = [...raw.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim()].slice(0, MAX_TEXT_CHARS).join("").trim();
        if (text !== "") return text;
      }
      return null;
    }

    const has_password_field = (doc) => deep_all(doc, "input").some((element) => element.type === "password");
    const flags_of = (element, page) => (page.acts_at_once(element) ? 0 : GRANTS_BIT) | (text_field(element) ? FIELD_BIT : 0) | (plain_link(element) ? LINK_BIT : 0);
    // What a target must still be at its pick.
    const identity_of = (element, page) => JSON.stringify([element.localName, element.id, element.className, element.getAttribute("href"), element.getAttribute("role"), element.getAttribute("type"), String(element.textContent ?? "").length, flags_of(element, page)]);

    function box_of(element) {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    }
    // A target under another element is not what the user sees at its box.
    function shows_at(doc, element, x, y) {
      let hit = doc.elementFromPoint(x, y);
      while (shadow_of(hit)) {
        const deeper = shadow_of(hit).elementFromPoint(x, y);
        if (!deeper || deeper === hit) break;
        hit = deeper;
      }
      for (let node = hit; node; node = node.assignedSlot ?? node.parentNode ?? node.host) if (node === element) return true;
      return false;
    }

    function usable(element) {
      if (element.disabled === true || !element.checkVisibility()) return false;
      // The handoff button holds an invisible input over its whole box. The button alone is the target.
      if (element.localName !== "button" && element.closest(".search-handoff-button")) return false;
      if (element.localName === "input" && element.type === "hidden") return false;
      const role = element.getAttribute("role");
      if (["a", "area", "button", "input", "select", "textarea", "summary"].includes(element.localName)) return element.localName !== "a" || element.hasAttribute("href");
      return (role !== null && ROLES.has(role)) || element.isContentEditable === true;
    }

    // The targets the user sees in the viewport, each with its box clipped to the viewport for chrome and kept whole for the pick's check.
    // An image's own web address, for the images filter.
    const image_href = (element) => (element.localName === "img" && typeof element.currentSrc === "string" && /^https?:\/\/\S+$/i.test(element.currentSrc) ? element.currentSrc : undefined);

    // A picture copy takes any loaded image, one with no web address too, because it reads the pixels the page already holds.
    const image_loaded = (element) => element.localName === "img" && element.complete === true && element.naturalWidth > 0 && element.naturalHeight > 0;

    // A frame's own web address, as the `src` it was told to load. The frame's document is never read, so a frame of another site gives up nothing else.
    const frame_href = (element) => (["iframe", "frame"].includes(element.localName) && typeof element.src === "string" && /^https?:\/\/\S+$/i.test(element.src) ? element.src : undefined);
    // A media element's own web address, for the copy of `hint_media`. A blob: or data: source has no address to give, so it gets no copy label.
    const MEDIA = "video, audio";
    const media_href = (element) => (element.matches(MEDIA) && typeof element.currentSrc === "string" && /^https?:\/\/\S+$/i.test(element.currentSrc) ? element.currentSrc : undefined);
    // Play or pause, on the user's own hint key. Firefox lets a play with sound start only from user input, so this one call runs marked as user input, and the mark ends before it returns.
    // The play promise comes back for the reply: a refusal comes at once, and a buffering source resolves only once playback runs, so a promise still pending after the grace counts as started, as in the media keys.
    const PLAY_GRACE_MS = 300;
    function toggle_media(element) {
      if (!element.paused && !element.ended) return void element.pause();
      const input = content.windowUtils.setHandlingUserInput(true);
      let started;
      try {
        started = element.play();
      } finally {
        input.destruct();
      }
      return started && Promise.race([started, new Promise((resolve) => setTimeout(resolve, PLAY_GRACE_MS))]);
    }

    // The filters of `hf` and what each goes with (the same lists as chrome hints, which holds the other copy of this table). The request names a filter only.
    const FILTERS = ["links", "images", "buttons", "every", "prose", "inputs", "scrollable", "headings", "swipeable", "frames", "media", "draggable", "drop", "lists"];
    const FOLLOW_FILTERS = ["links", "buttons", "every", "prose", "inputs"];
    const FOCUS_FILTERS = ["inputs", "scrollable", "headings", "swipeable", "frames"];
    // The actions of `hx`. A double click and a download wait for the user's Enter on every target, so `pick` forces the grant for them.
    const HOVER_FILTERS = ["links", "buttons", "every", "prose", "inputs", "frames"];
    const DOUBLE_CLICK_FILTERS = ["buttons", "every", "prose", "inputs"];
    const DOWNLOAD_FILTERS = ["links", "images"];
    const ALWAYS_ENTER_ACTIONS = ["double_click", "download"];
    // The action of `hint_context_menu`, the same lists as chrome hints. A pick opens a menu and changes nothing, so it runs at once.
    const CONTEXT_MENU_FILTERS = [undefined, "links", "images", "buttons", "every", "prose", "inputs"];
    // The actions of `ht`. The frame script reads the text, markup or selector and chrome copies it, the typed label having been checked there.
    const TEXT_ACTIONS = ["copy_text", "copy_html", "copy_selector"];
    const MAX_COPY_BYTES = 65536;
    // The picture copy of `ht`: a loaded image drawn on a canvas, sent to chrome as the base64 of a PNG. The PNG is at most 8 MB and the picture at most 16 million pixels.
    const IMAGE_ACTION = "copy_image";
    const MAX_IMAGE_BASE64_CHARS = Math.ceil((8 * 1024 * 1024) / 3) * 4;
    const MAX_IMAGE_PIXELS = 1 << 24;
    const LINK_ACTIONS = ["tab", "background", "yank", "window"];
    // The grabs and their sources, the same lists as chrome hints'. Only `grab` has a target pass, on `drop`.
    const GRAB_ACTIONS = ["grab", "grab_move"];
    const GRAB_SOURCES = ["draggable", "buttons", "every", "prose", "inputs", "images", "media"];
    function allowed_pair(action, filter) {
      if (GRAB_ACTIONS.includes(action) || filter === "draggable" || filter === "drop") return (action === "grab" && filter === "drop") || (GRAB_ACTIONS.includes(action) && GRAB_SOURCES.includes(filter));
      if (filter === "media") return action === "follow" || action === "yank" || action === "media_mode";
      if (action === "focus") return FOCUS_FILTERS.includes(filter);
      if (action === "follow") return filter === undefined || FOLLOW_FILTERS.includes(filter);
      if (action === "hover") return HOVER_FILTERS.includes(filter);
      if (action === "double_click") return DOUBLE_CLICK_FILTERS.includes(filter);
      if (action === "download") return DOWNLOAD_FILTERS.includes(filter);
      if (action === "context_menu") return CONTEXT_MENU_FILTERS.includes(filter);
      if (TEXT_ACTIONS.includes(action)) return filter === "every";
      if (action === IMAGE_ACTION) return filter === "images";
      if (filter === "frames") return action === "yank" || action === "inspect";
      return LINK_ACTIONS.includes(action) && (filter === undefined || filter === "links" || filter === "images");
    }
    const BUTTONS = "button, [role=button], input[type=button], input[type=submit], input[type=reset], input[type=image]";
    const HEADINGS = "h1, h2, h3, h4, h5, h6, [role=heading]";
    const NO_OWN_TEXT = new Set(["script", "style", "noscript", "template", "textarea", "option", "title", "meta", "link", "head", "svg", "math", "text", "tspan", "desc", "defs", "datalist", "optgroup", "select"]);
    const PAGE_ROOTS = new Set(["html", "body"]);
    const has_own_text = (element) => !NO_OWN_TEXT.has(element.localName) && !element.hidden && [...element.childNodes].some((node) => node.nodeType === 3 && String(node.nodeValue).trim() !== "");
    const every_target = (element) => !PAGE_ROOTS.has(element.localName) && (element.children.length !== 1 || has_own_text(element) || usable(element));
    function scroll_box(element) {
      if (PAGE_ROOTS.has(element.localName)) return false;
      const style = element.ownerDocument.defaultView.getComputedStyle(element);
      const scrolls = (overflow) => overflow === "auto" || overflow === "scroll" || overflow === "overlay";
      return (element.scrollHeight > element.clientHeight && scrolls(style.overflowY)) || (element.scrollWidth > element.clientWidth && scrolls(style.overflowX));
    }
    // A scroll-snap box. A carousel that moves by transform has no scroll for `j` and `k` to move, so it stays out.
    const swipe_box = (element) => element.ownerDocument.defaultView.getComputedStyle(element).scrollSnapType !== "none";
    // The candidates of a filter of `hf` and whether one counts. `every`, `prose`, `scrollable` and `swipeable` name boxes that are no control, so they take no `usable` test, only the visible one.
    function filter_source(doc, filter, action) {
      if (filter === "draggable") return { selector: "*", counts: (element) => element.checkVisibility() && grab_routes()?.draggable(element) === true };
      if (filter === "drop") return { selector: "*", counts: (element) => element.checkVisibility() && every_target(element) };
      if (filter === "media") return { selector: MEDIA, counts: (element) => element.checkVisibility() && (action !== "yank" || media_href(element) !== undefined) };
      if (filter === "frames") return { selector: "iframe, frame", counts: (element) => element.checkVisibility() && (action !== "yank" || frame_href(element) !== undefined) };
      if (filter === "buttons") return { selector: BUTTONS, counts: usable };
      if (filter === "inputs") return { selector: "input, textarea, select, [contenteditable]", counts: usable };
      if (filter === "headings") return { selector: HEADINGS, counts: (element) => element.checkVisibility() && String(element.innerText ?? "").trim() !== "" };
      if (filter === "prose") return { selector: "*", counts: (element) => element.checkVisibility() && has_own_text(element) };
      if (filter === "every") return { selector: "*", counts: (element) => element.checkVisibility() && every_target(element) };
      return { selector: "*", counts: (element) => element.checkVisibility() && (scroll_box(element) || (filter === "swipeable" && swipe_box(element))) };
    }

    const needs_link = (action, filter, images) => filter !== "frames" && filter !== "media" && (images || LINK_ACTIONS.includes(action) || action === "download" || filter === "links");
    // A download and a hover take any link with a web address: the plain link rule leaves out a link that downloads, which is the point of the first.
    const link_counts = (element, flags, action) => (action === "download" || action === "hover" || action === "context_menu" ? web_href(element) !== undefined : (flags & LINK_BIT) !== 0);

    function collect_targets(win, doc, action, page, filter) {
      const images = filter === "images";
      const source = filter !== undefined && filter !== "links" && !images ? filter_source(doc, filter, action) : undefined;
      const view_width = win.innerWidth;
      const view_height = win.innerHeight;
      const found = [];
      const seen = new Set();
      const guessed = grab_drop_candidates(doc, filter);
      for (const element of guessed ?? deep_all(doc, images ? "img" : source ? source.selector : CANDIDATES)) {
        if (found.length >= MAX_TARGETS) break;
        if (element === grab_source?.element || (guessed && !element.checkVisibility())) continue;
        if (seen.has(element) || (!guessed && !(images ? (action === IMAGE_ACTION ? image_loaded(element) : image_href(element) !== undefined) && element.checkVisibility() : source ? source.counts(element) : usable(element)))) continue;
        seen.add(element);
        if (page.never?.(element)) continue;
        // A play or a pause changes nothing the page keeps, so a media target acts at once on every page.
        const flags = images ? LINK_BIT : filter === "media" || GRAB_ACTIONS.includes(action) ? 0 : flags_of(element, page);
        if (needs_link(action, filter, images) && !(images || link_counts(element, flags, action))) continue;
        const box = box_of(element);
        const center_x = box.left + box.width / 2;
        const center_y = box.top + box.height / 2;
        if (box.width < MIN_SIDE_PX || box.height < MIN_SIDE_PX || center_x < 0 || center_y < 0 || center_x > view_width || center_y > view_height) continue;
        if (!shows_at(doc, element, center_x, center_y)) continue;
        const left = Math.max(0, box.left);
        const top = Math.max(0, box.top);
        const shown = { left, top, width: Math.min(box.left + box.width, view_width) - left, height: Math.min(box.top + box.height, view_height) - top };
        if (shown.width < MIN_SIDE_PX || shown.height < MIN_SIDE_PX) continue;
        // A download keeps the address it labelled, because an image can swap its source for one of the same size and keep the same identity.
        found.push({ element, box, shown, flags, identity: identity_of(element, page), ...(action === "download" && { address: images ? image_href(element) : web_href(element) }), ...(action === "yank" && filter === "frames" && { address: frame_href(element) }), ...(action === "yank" && filter === "media" && { address: media_href(element) }) });
      }
      return found;
    }

    const inner_of = (win) => win?.windowGlobalChild?.innerWindowId;

    // ---- Grab: the source of `;gg` waits here between its pick and the target pass. Chrome never holds it, and only a pick of the source pass sets it.
    // The drag routes and the drop guess are the web grab's, which the grab feature's frame script lends on the frame scripts' shared global (browser_module/sources/grab_frame.js).
    const grab_routes = () => globalThis.desertfox_grab_routes?.get?.(this_tab);

    // ---- Media wake: in the media mode, `f` holds the player's controls shown while it labels them, as the web page's hints do (src/content/hints/wake_player.ts).
    // The media feature's frame script lends the main video and the player search on the shared global only while its mode runs (browser_module/sources/media_frame.js), so a wake never outlives the mode.
    const media_routes = () => globalThis.desertfox_media_routes?.get?.(this_tab);
    // 500 ms is under half of the 3 s a player waits to hide its bar. A player ignores a move to the point it saw last, so each tick moves the point by a pixel within WAKE_WIGGLE_PX.
    const WAKE_INTERVAL_MS = 500;
    const WAKE_WIGGLE_PX = 40;
    const WAKE_STEPS = [["pointermove", 0], ["mousemove", 0]];
    // { stop, player } of the one running wake. `player` is held weakly, as the video is.
    let wake;
    function stop_wake() {
      wake?.stop();
      wake = undefined;
    }
    // True when the wake runs: the mode is on and the page holds a video in view.
    function start_wake(win) {
      stop_wake();
      const routes = media_routes();
      const video = routes?.main_video(win);
      if (!video) return false;
      const player = routes.find_player(video).player;
      const weak_video = new WeakRef(video);
      let tick = 0;
      const stop = () => clearInterval(timer);
      const move = () => {
        const target = weak_video.deref();
        if (!media_routes() || !target?.isConnected || win.document.hidden) return stop_wake();
        const box = target.getBoundingClientRect();
        const at = { x: box.left + box.width / 2 + (tick++ % WAKE_WIGGLE_PX), y: box.top + box.height / 2 };
        // A player that listens on an overlay gets the move there.
        const top = win.document.elementFromPoint(at.x, at.y);
        send_pointer_events(top && player.contains(top) ? top : target, win, at, WAKE_STEPS);
      };
      const timer = setInterval(move, WAKE_INTERVAL_MS);
      wake = { stop, player: new WeakRef(player) };
      move();
      return true;
    }
    const inside = (player, element) => {
      for (let up = element; up; up = up.parentElement ?? up.getRootNode?.().host) if (up === player) return true;
      return false;
    };
    // The woken player's targets first, in document order, and how many they are. The extension gives them the shortest labels.
    function player_first(found) {
      const player = wake?.player.deref();
      if (!player) return { found, first: 0 };
      const led = found.filter((target) => inside(player, target.element));
      return { found: [...led, ...found.filter((target) => !led.includes(target))], first: led.length };
    }
    let grab_source = null;
    let grab_source_timer;
    // The source waits for the target pass as long as a session may sit idle, and goes with its page. A new source collect drops it too, in the collect handler.
    function release_grab_source() {
      grab_source = null;
      clearTimeout(grab_source_timer);
      removeEventListener("pagehide", on_source_pagehide, true);
    }
    function on_source_pagehide(event) {
      if (event.target === content?.document) release_grab_source();
    }
    function hold_grab_source(held) {
      release_grab_source();
      grab_source = held;
      grab_source_timer = setTimeout(release_grab_source, IDLE_MS);
      addEventListener("pagehide", on_source_pagehide, true);
    }
    // The places the source can likely go, the web's guess, or undefined to label every element.
    function grab_drop_candidates(doc, filter) {
      if (filter !== "drop" || !grab_source) return undefined;
      return grab_routes()?.drop_targets(grab_source.element)?.filter((element) => element.ownerDocument === doc);
    }
    // Still the element the source pass drew, on the same page.
    const grab_source_holds = (source, inner) => !!source && source.inner === inner && inner_of(content) === inner && content.location.href === source.url && source.element.isConnected && source.element.checkVisibility();

    // The one open session: the collect request it answered, its document, its action and kind, and the targets by id of each read it keeps, by the request that read answered.
    let session = null;
    let next_id = 1;
    const GONE_EVENTS = ["mousedown", "scroll", "resize", "pagehide", "visibilitychange"];

    function end_session() {
      // A wake of a start that opened no session stops here too.
      stop_wake();
      const ended = session;
      if (!ended) return;
      session = null;
      clearTimeout(ended.timer);
      for (const type of GONE_EVENTS) removeEventListener(type, on_gone_event, true);
    }

    // The page changed under the labels, or the session sat idle: chrome ends the session or the Enter mark.
    function on_gone_event(event) {
      const owner = session;
      if (!owner) return;
      if (event.type === "mousedown" && !event.isTrusted) return;
      // A frame's own document going away leaves the labels of the page in place.
      if (event.type === "pagehide" && event.target !== content?.document) return;
      if (event.type === "visibilitychange" && content?.document?.visibilityState === "visible") return;
      end_session();
      sendAsyncMessage(MESSAGE_PREFIX + "gone", { session: owner.req, inner: owner.inner });
    }

    function restart_idle(owner) {
      clearTimeout(owner.timer);
      owner.timer = setTimeout(() => on_gone_event({ type: "idle" }), IDLE_MS);
    }

    // One read: its targets by id, and the rows and texts of them for chrome. `ids` keeps each element's id across the reads of a session. An element the page rewrote (another identity or address) is another target, so its old label does not name it.
    function read_of(found, { action, page, ids }) {
      const targets = new Map();
      const rows = [];
      const texts = [];
      let text_chars = 0;
      for (const target of found) {
        const known = ids.get(target.element);
        const id = known?.identity === target.identity && known.address === target.address ? known.id : next_id++;
        ids.set(target.element, { id, identity: target.identity, address: target.address });
        targets.set(id, target);
        const { shown } = target;
        rows.push([id, shown.left, shown.top, shown.width, shown.height, target.flags]);
        // A grab sends no text of the page.
        const text = GRAB_ACTIONS.includes(action) ? null : text_of(target.element, page);
        text_chars += text?.length ?? 0;
        texts.push(text_chars <= MAX_TEXTS_CHARS ? text : null);
      }
      return { targets, rows, texts };
    }

    // The collect handler ended the old session before the wake started, so this does not end the session again: that would stop the new wake.
    function begin_session(req, inner, action, page, found, options) {
      const ids = new WeakMap();
      const { targets, rows, texts } = read_of(found, { action, page, ids });
      session = { req, inner, action, page, ids, reads: new Map([[req, targets]]), filter: options.filter, rapid: options.rapid, url: content.location.href, timer: undefined, ...(options.filter === "drop" && { grab_source }) };
      restart_idle(session);
      for (const type of GONE_EVENTS) addEventListener(type, on_gone_event, true);
      return { rows, texts };
    }

    // Why a page that chrome asked about gets no labels now, or undefined.
    function page_refusal(doc, page) {
      if (!page.matches(doc)) return "not_here";
      if (doc.visibilityState !== "visible") return "changed";
      // A login form of a host that policy added, or of a listed one: hints never run where a password is typed.
      return !page.permits_password_inputs && has_password_field(doc) ? "login_form" : undefined;
    }

    listen("collect", ({ data }) => {
      const { req, inner, kind, action } = data ?? {};
      if (!Number.isSafeInteger(req)) return;
      const options = { filter: FILTERS.includes(data.filter) ? data.filter : undefined, rapid: data.rapid === true && (action === "background" || action === "yank") };
      const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "targets", { req, inner, ...fields });
      // An image's click lands on the control around it, so images never go with `follow`, and each other filter goes only with the action its list names.
      if (!allowed_pair(action, options.filter)) return reply({ error: "not_here" });
      try {
        end_session();
        // The target pass takes the source its own pass picked, and every other collect drops it, whatever it answers.
        const held_source = grab_source;
        release_grab_source();
        const win = content;
        const doc = win?.document;
        if (!module_on() || inner_of(win) !== inner) return reply({ error: "changed" });
        const page = typeof kind === "string" && Object.hasOwn(CONTENT_PAGES, kind) ? CONTENT_PAGES[kind] : undefined;
        if (!page || (page.actions && !page.actions.includes(action))) return reply({ error: "not_here" });
        const refusal = page_refusal(doc, page);
        if (refusal) return reply({ error: refusal });
        if (options.filter === "drop") {
          if (!grab_source_holds(held_source, inner) || !grab_routes()) return reply({ error: "changed" });
          grab_source = held_source;
        } else if (GRAB_ACTIONS.includes(action) && !grab_routes()) return reply({ error: "not_here" });
        // The controls need the time of the reads to show, so the wake starts first.
        const woken = data.wake === true && start_wake(win);
        // The wake's events run page scripts, which can mount a login form at once, so the rule is read again before any target leaves.
        const refused_after_wake = woken ? page_refusal(doc, page) : undefined;
        if (refused_after_wake) {
          stop_wake();
          release_grab_source();
          return reply({ error: refused_after_wake });
        }
        const { found, first } = player_first(collect_targets(win, doc, typeof action === "string" ? action : "follow", page, options.filter));
        // A woken player may mount its controls a moment later, so a woken start with no target still opens its session for the late read.
        if (found.length === 0 && !woken) {
          release_grab_source();
          return reply({ error: "nothing" });
        }
        reply({ dpr: win.devicePixelRatio, ...begin_session(req, inner, action, page, found, options), ...(first > 0 && { first }), ...(woken && { woken: true }) });
        // The target session holds the source from here, so its end lets the element go.
        release_grab_source();
      } catch (_) {
        release_grab_source();
        end_session();
        reply({ error: "changed" });
      }
    });

    // Collects the open session's targets again for its own action. The request names no action, so it can ask for nothing the collect did not. `shows` names the read whose labels show, which stay pickable, since a key can drop the new read. A refusal leaves the session for chrome to end.
    listen("recollect", ({ data }) => {
      const { req, inner, session: tag, shows } = data ?? {};
      if (!Number.isSafeInteger(req)) return;
      const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "targets", { req, inner, ...fields });
      const owner = session;
      try {
        const win = content;
        if (!owner || owner.req !== tag || owner.inner !== inner || inner_of(win) !== inner || win.location.href !== owner.url || !module_on()) return reply({ error: "changed" });
        const refusal = page_refusal(win.document, owner.page);
        if (refusal) return reply({ error: refusal });
        restart_idle(owner);
        const { found, first } = player_first(collect_targets(win, win.document, owner.action, owner.page, owner.filter));
        const { targets, rows, texts } = read_of(found, owner);
        owner.reads = new Map([...owner.reads].filter(([read]) => read === (shows ?? owner.req))).set(req, targets);
        reply({ dpr: win.devicePixelRatio, rows, texts, ...(first > 0 && { first }) });
      } catch (_) {
        reply({ error: "changed" });
      }
    });

    // The pointer events of a mouse as the page's scripts see them, sent at the element's center: the same sequence as `;h` and `;2` send on a web page. They are synthetic here, as on a web page, so a CSS :hover rule does not set. A double click is two presses with the click counts 1 and 2, a click after each, then dblclick. False when something else covers the center now.
    const ENTER_STEPS = [["pointerover", 0], ["mouseover", 0], ["pointerenter", 0], ["mouseenter", 0]];
    const HOVER_STEPS = [...ENTER_STEPS, ["pointermove", 0], ["mousemove", 0]];
    const DOUBLE_CLICK_STEPS = [...ENTER_STEPS, ...[1, 2].flatMap((count) => [["pointerdown", 0], ["mousedown", count], ["pointerup", 0], ["mouseup", count], ["click", count]]), ["dblclick", 2]];
    function send_pointer_events(element, view, at, steps) {
      for (const [type, detail] of steps) {
        const pointer = type[0] === "p";
        const stays_inside = /(enter|leave)$/.test(type);
        const init = { bubbles: !stays_inside, cancelable: true, composed: !stays_inside, button: 0, buttons: type.endsWith("down") ? 1 : 0, clientX: at.x, clientY: at.y, pointerType: "mouse", isPrimary: true, ...(!pointer && { detail }) };
        element.dispatchEvent(new (pointer || type === "click" ? view.PointerEvent : view.MouseEvent)(type, init));
      }
    }
    function pointer_events(element, steps) {
      const box = box_of(element);
      const at = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      if (!shows_at(content.document, element, at.x, at.y)) return false;
      send_pointer_events(element, content, at, steps);
      return true;
    }

    // Opens Firefox's own context menu at the element's center, as a right click does, with an event Firefox treats as a real one. The frame script's window sends it, never the page, so the menu is Firefox's and no page script can start it.
    function open_context_menu(element) {
      const box = box_of(element);
      const at = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      if (typeof content.synthesizeMouseEvent !== "function" || !shows_at(content.document, element, at.x, at.y)) return false;
      content.synthesizeMouseEvent("contextmenu", at.x, at.y, { button: 2, buttons: 0, clickCount: 1, modifiers: 0 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false });
      return true;
    }

    // The text a copy of `ht` takes from a target: its text, its markup or a selector for it, cut to MAX_COPY_BYTES of UTF-8 at a whole character. The selector is a port of src/content/lib/selector_of.ts, as in chrome hints.
    // selector_of port: begin
    const GENERATED_NAME = /\d{4,}|[0-9a-f]{8,}|^(css|sc|jsx)-/i;
    const PLAIN_NAME = /^[A-Za-z_][\w-]*$/;
    const usable_name = (name) => PLAIN_NAME.test(name) && !GENERATED_NAME.test(name);
    function selector_step(node, siblings) {
      const same_tag = Array.from(siblings).filter((sibling) => sibling.localName === node.localName);
      if (same_tag.length <= 1) return node.localName;
      const classes = Array.from(node.classList).filter(usable_name);
      if (classes.length > 0) {
        const shared = same_tag.filter((sibling) => {
          const own = new Set(Array.from(sibling.classList));
          return classes.every((name) => own.has(name));
        });
        if (shared.length === 1) return node.localName + classes.map((name) => `.${name}`).join("");
      }
      return `${node.localName}:nth-of-type(${same_tag.indexOf(node) + 1})`;
    }
    function selector_of(element) {
      const root = element.getRootNode();
      const count_matches = (selector) => root.querySelectorAll(selector).length;
      const steps = [];
      for (let node = element; node; node = node.parentElement) {
        if (usable_name(node.id) && count_matches(`#${node.id}`) === 1) {
          steps.push(`#${node.id}`);
          break;
        }
        steps.push(selector_step(node, node.parentNode?.children ?? [node]));
      }
      for (let length = 1; length < steps.length; length++) {
        const selector = steps.slice(0, length).reverse().join(" > ");
        if (count_matches(selector) === 1) return selector;
      }
      return steps.reverse().join(" > ");
    }
    // selector_of port: end
    function cut_to_copy_cap(text) {
      const bytes = new TextEncoder().encode(text.slice(0, MAX_COPY_BYTES));
      if (bytes.length <= MAX_COPY_BYTES) return text.slice(0, MAX_COPY_BYTES);
      let end = MAX_COPY_BYTES;
      while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
      return new TextDecoder().decode(bytes.subarray(0, end));
    }
    // A template's content is no child of the template, yet the markup holds it, so the walk goes into it.
    const holds_password = (root) => root.matches?.("input[type=password]") === true || [...root.querySelectorAll("input[type=password], template")].some((inner) => inner.localName === "input" || holds_password(inner.content));
    function copy_reply(element, action) {
      if (action !== "copy_selector" && holds_password(element)) return { ok: false, error: "password" };
      const text = action === "copy_selector" ? selector_of(element) : action === "copy_html" ? element.outerHTML : String(element.textContent ?? "").trim();
      return typeof text === "string" && text.trim() !== "" ? { ok: true, text: cut_to_copy_cap(text) } : { ok: false, error: "nothing_to_copy" };
    }

    // This code runs as the system, so a canvas gives up the pixels of any image. A page's own code could not read a cross-origin picture, so the copy waits for the same rule: the image comes from the page's own origin, or a CORS request let it in.
    // A page's own canvas also taints a non-CORS image that went through a cross-origin redirect, whatever its final origin, so that case needs `hadCrossOriginRedirects` to be false. A request that does not say refuses.
    // The request's `CORSMode` takes the values of the platform's CORSMode: 0 none, 1 anonymous, 2 with credentials. Only the two CORS values count, so a value this code does not know refuses.
    const CORS_MODES_THAT_READ = [1, 2];
    function image_is_readable(element) {
      const request = element.getRequest(Components.interfaces.nsIImageLoadingContent.CURRENT_REQUEST);
      if (!request) return false;
      return CORS_MODES_THAT_READ.includes(request.CORSMode) || (request.hadCrossOriginRedirects === false && element.ownerDocument.nodePrincipal.subsumes(request.imagePrincipal));
    }
    function image_reply(element) {
      if (!image_loaded(element)) return { ok: false, error: "image_not_loaded" };
      if (!image_is_readable(element)) return { ok: false, error: "image_tainted" };
      if (element.naturalWidth * element.naturalHeight > MAX_IMAGE_PIXELS) return { ok: false, error: "image_too_large" };
      const canvas = element.ownerDocument.createElement("canvas");
      canvas.width = element.naturalWidth;
      canvas.height = element.naturalHeight;
      canvas.getContext("2d").drawImage(element, 0, 0);
      const prefix = "data:image/png;base64,";
      const url = canvas.toDataURL("image/png");
      if (!url.startsWith(prefix)) return { ok: false, error: "gone" };
      return url.length - prefix.length <= MAX_IMAGE_BASE64_CHARS ? { ok: true, png: url.slice(prefix.length) } : { ok: false, error: "image_too_large" };
    }

    // One pick per session. A target that waits for Enter runs only with `confirmed: true`.
    listen("pick", ({ data }) => {
      const { req, inner, session: tag, id, confirmed, read } = data ?? {};
      if (!Number.isSafeInteger(req)) return;
      const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "picked", { req, inner, ...fields });
      const owner = session;
      try {
        // A page that changed its route in place keeps its document, and a control alike can sit where the picked one was.
        if (!owner || owner.req !== tag || owner.inner !== inner || inner_of(content) !== inner || content.location.href !== owner.url || !module_on()) return reply({ ok: false, error: "gone" });
        // A rapid session stays for the next pick, and its idle time starts over.
        if (owner.rapid) restart_idle(owner);
        else end_session();
        const target = owner.reads.get(read ?? owner.req)?.get(id);
        if (!target) return reply({ ok: false, error: "gone" });
        const { element } = target;
        if (!element.isConnected || !element.checkVisibility()) return reply({ ok: false, error: "gone" });
        const now = box_of(element);
        if (Math.abs(now.left - target.box.left) > MOVED_PX || Math.abs(now.top - target.box.top) > MOVED_PX) return reply({ ok: false, error: "moved" });
        if (identity_of(element, owner.page) !== target.identity) return reply({ ok: false, error: "changed" });
        if (GRAB_ACTIONS.includes(owner.action)) return grab_pick(owner, target, confirmed, reply);
        if (owner.action === "focus") {
          if (owner.filter !== "frames" && !element.hasAttribute("tabindex") && element.tabIndex < 0) {
            element.setAttribute("tabindex", "-1");
            element.addEventListener("blur", () => element.removeAttribute("tabindex"), { once: true });
          }
          element.focus();
          return reply({ ok: true });
        }
        // The same rule as in chrome hints: a double click and a download wait for the user's Enter, whatever the target is. This end holds it too, so a pick sent without the Enter does nothing.
        if (ALWAYS_ENTER_ACTIONS.includes(owner.action) && confirmed !== true) return reply({ ok: false, error: "needs_enter" });
        if (TEXT_ACTIONS.includes(owner.action)) return reply(copy_reply(element, owner.action));
        if (owner.action === IMAGE_ACTION) return reply(image_reply(element));
        if (owner.action === "hover") return reply(pointer_events(element, HOVER_STEPS) ? { ok: true } : { ok: false, error: "gone" });
        if (owner.action === "double_click") return reply(pointer_events(element, DOUBLE_CLICK_STEPS) ? { ok: true } : { ok: false, error: "gone" });
        if (owner.action === "context_menu") return reply(open_context_menu(element) ? { ok: true } : { ok: false, error: "gone" });
        if (owner.action === "download") {
          const href = owner.filter === "images" ? image_href(element) : web_href(element);
          if (href !== target.address) return reply({ ok: false, error: "changed" });
          return reply(href ? { ok: true, href } : { ok: false, error: "no_link" });
        }
        if (owner.filter === "media") {
          // As for an inspect pick, the reference names the element in this process, for the media frame script to pin. It carries nothing else of the page.
          if (owner.action === "media_mode") {
            const { ContentDOMReference } = ChromeUtils.importESModule("resource://gre/modules/ContentDOMReference.sys.mjs");
            return reply({ ok: true, ref: ContentDOMReference.get(element) });
          }
          if (owner.action !== "yank") {
            const started = toggle_media(element);
            if (started === undefined) return reply({ ok: true });
            return void started.then(() => reply({ ok: true }), () => reply({ ok: false, error: "play_refused" }));
          }
          const href = media_href(element);
          return reply(href !== undefined && href === target.address ? { ok: true, href } : { ok: false, error: "changed" });
        }
        // The reference names the element in this process, and chrome opens the inspector on it. It carries nothing else of the page.
        if (owner.action === "inspect") {
          const { ContentDOMReference } = ChromeUtils.importESModule("resource://gre/modules/ContentDOMReference.sys.mjs");
          return reply({ ok: true, ref: ContentDOMReference.get(element) });
        }
        if (owner.action === "yank" && owner.filter === "frames") {
          const href = frame_href(element);
          return reply(href !== undefined && href === target.address ? { ok: true, href } : { ok: false, error: "changed" });
        }
        if (owner.action !== "follow") {
          const href = (target.flags & LINK_BIT) !== 0 ? (owner.filter === "images" ? image_href(element) : web_href(element)) : undefined;
          return reply(href ? { ok: true, href } : { ok: false, error: "no_link" });
        }
        if ((target.flags & GRANTS_BIT) !== 0 && confirmed !== true) return reply({ ok: false, error: "needs_enter" });
        if ((target.flags & FIELD_BIT) !== 0) element.focus();
        else (owner.page.click_target?.(element) ?? element).click();
        reply({ ok: true });
      } catch (_) {
        reply({ ok: false, error: "gone" });
      }
    });

    // The source pick keeps the element for the target pass. The drop runs only with `confirmed: true`, on a source that is still the one drawn, and answers only whether the page took it.
    // A `grab_move` pick presses the element at once and leaves it to the grab feature's frame script, which moves it on chrome's keys and drops it on the user's Enter.
    function grab_pick(owner, target, confirmed, reply) {
      if (owner.action === "grab_move") return reply(grab_routes()?.hold?.(target.element) === true ? { ok: true } : { ok: false, error: "drag_refused" });
      if (owner.filter !== "drop") {
        hold_grab_source({ element: target.element, inner: owner.inner, url: owner.url });
        return reply({ ok: true });
      }
      if (confirmed !== true) return reply({ ok: false, error: "needs_enter" });
      const routes = grab_routes();
      if (!routes || !grab_source_holds(owner.grab_source, owner.inner)) return reply({ ok: false, error: "gone" });
      void routes.drag(owner.grab_source.element, target.element).then(
        (dropped) => reply({ ok: true, dropped: dropped === true }),
        () => reply({ ok: false, error: "gone" }),
      );
    }

    // The page's web links for the page links feature, read on request. Nothing is kept. The cap is the feature's own (500 pairs, 60 KB), and chrome checks every pair again.
    const MAX_LINKS = 500;
    const MAX_LINK_BYTES = 60000;
    const MAX_LINK_ADDRESS_CHARS = 2048;
    const MAX_LINK_TEXT_CHARS = 512;
    const LINK_ADDRESS = /^(?:https?|ftp|file):\S*$/i;
    const link_label = (element) => [...String(element.innerText || element.getAttribute("aria-label") || element.getAttribute("title") || "").replace(/\s+/g, " ").trim()].slice(0, MAX_LINK_TEXT_CHARS).join("");
    const without_fragment = (address) => String(address).split("#")[0];
    // Pages whose links are read but whose controls hints never touch (page code is off there). The PDF viewer's links are the annotation layer of the pages it has drawn, and its toolbar and dialogs hold none that count.
    const LINK_PAGES = {
      pdf: { selector: ".annotationLayer a[href]", matches: (doc) => !doc.nodePrincipal?.isSystemPrincipal && !doc.nodePrincipal?.addonId && doc.nodePrincipal?.spec.startsWith("resource://pdf.js/") },
      reader: { selector: "a[href]", matches: (doc) => !doc.nodePrincipal?.isSystemPrincipal && !doc.nodePrincipal?.addonId && doc.nodePrincipal?.spec.startsWith("about:reader?") && doc.documentURI.startsWith("about:reader?") },
    };
    function page_links(win, doc, link_scope, selector = "a[href]") {
      const pairs = [];
      const seen = new Set();
      let bytes = 2;
      for (const element of deep_all(doc, selector)) {
        const address = String(element.href ?? "");
        if (address.length > MAX_LINK_ADDRESS_CHARS || !LINK_ADDRESS.test(address) || seen.has(address)) continue;
        if (address.includes("#") && without_fragment(address) === without_fragment(doc.URL)) continue;
        if (!element.checkVisibility()) continue;
        if (link_scope === "viewport") {
          const box = element.getBoundingClientRect();
          if (box.width <= 0 || box.height <= 0 || box.right <= 0 || box.bottom <= 0 || box.left >= win.innerWidth || box.top >= win.innerHeight) continue;
        }
        const pair = [address, link_label(element)];
        bytes += new TextEncoder().encode(JSON.stringify(pair)).length + 1;
        if (bytes > MAX_LINK_BYTES) break;
        seen.add(address);
        pairs.push(pair);
        if (pairs.length === MAX_LINKS) break;
      }
      return pairs;
    }

    listen("links", ({ data }) => {
      const { req, inner, kind, scope: link_scope } = data ?? {};
      if (!Number.isSafeInteger(req)) return;
      const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "linked", { req, inner, ...fields });
      try {
        const win = content;
        const doc = win?.document;
        if (!module_on() || inner_of(win) !== inner || (link_scope !== "page" && link_scope !== "viewport")) return reply({ error: "changed" });
        const pages = typeof kind === "string" ? [CONTENT_PAGES, LINK_PAGES].find((table) => Object.hasOwn(table, kind)) : undefined;
        const page = pages?.[kind];
        if (!page || page.no_links || !page.matches(doc)) return reply({ error: "not_here" });
        reply({ pairs: page_links(win, doc, link_scope, page.selector) });
      } catch (_) {
        reply({ error: "changed" });
      }
    });

    listen("clear", ({ data }) => {
      if (session && session.req === data?.session) end_session();
    });

    // Item mode's frame script (browser_module/sources/item_frame.js) reads the page rule, what acts at once and a target's identity from here, on the frame scripts' shared global, so the two serve the same pages and press alike. A page reaches none of it.
    // A later load of the module defines it again, so it stays configurable. Only privileged code can redefine it.
    const page_of = (kind, doc) => (typeof kind === "string" && Object.hasOwn(CONTENT_PAGES, kind) && CONTENT_PAGES[kind].matches(doc) ? CONTENT_PAGES[kind] : undefined);
    Object.defineProperty(globalThis, "desertfox_content_page_rules", { value: Object.freeze({ module_on, page_of, text_field, web_href, identity_of, holds_password: has_password_field }), configurable: true });
  }
})(this);
