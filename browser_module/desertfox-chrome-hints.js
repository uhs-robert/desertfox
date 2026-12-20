// DesertFox browser module, hints over Firefox's own UI: the nav bar, the tab strip, the bookmarks toolbar, the sidebar buttons, the menu bar, the rows of an open app menu,
// a permission prompt (doorhanger) and the downloads panel, the controls of a tab's prompt, a settings sub-dialog, the Library and Page Info, and the rows of the history, synced tabs and open tabs sidebar panels.
// The module collects the targets and sends only ids and boxes. The extension makes the labels, narrows them as the user types and names the target to pick. The module draws what it is told and runs one fixed action per target kind.
// Requests: chrome_hints.collect starts a session, chrome_hints.collect_here starts one where the user typed the binding, chrome_hints.draw shows labels, chrome_hints.pick runs a target, chrome_hints.clear ends it, chrome_hints.reload reads the targets again on the user's `r`.
// Pushes and calls back: chrome_hints.targets, chrome_hints.texts, chrome_hints.key, chrome_hints.end and chrome_hints.want.
// With an extension that runs hint mode keys (the state's `hint_mode_keys`), a session also has text mode: the module sends each target's text and every key as a token, and draws the typed text, the active label and the key line it is told.
// It lends its label drawing (the layer, the label checks, a whole draw) and its reads (the targets sent, the reload) to the DevTools hints through the core's `share_hint_drawing`.
//
// With the focus in chrome no content script hears a key, so this file takes the `hint.browser` bindings the extension lists in the state itself, and asks the extension to start.
// It makes a token for each such key: used once, within START_TOKEN_MS, and only in the window where the key was typed. No other start opens a session outside a browser window in front.
//
// A request alone never labels or marks a control that grants: the module must have seen a whole `hint.browser` binding typed outside a field in that window just before (START_KEY_MS), as gB typed in the page.
// A pick of a control that grants something (Allow, unblock a download, send a client certificate) does not click. It marks the control and waits for Enter, typed by the user in that window and seen here.
// No message can confirm, so a compromised extension that names the wrong target grants nothing on its own. `grants` holds the fixed table.
//
// It also labels a few of Firefox's own pages that run in this process (PAGE_HINT_PAGES), which no content script reaches. The key taker (desertfox-commands.js) calls the start it lends through the core's `share_page_hints` on the user's own hint key there.
// That start makes a token as a chrome-focus start does and pushes page_hints.want. The extension names the action and answers with page_hints.collect. Draw, key, pick and clear then go on the chrome_hints kinds.
// A pick there, on a doorhanger, on a grant panel and in a grant dialog runs only when the picked label is the one the user's own keys spelled, as forwarded from here: the extension names the target, the module checks it. Those keys count only after the labels showed 300 ms.
// In text mode the check is of the typed text: the target's own text must match it, and the last key must be Enter or a character that left that one match.
// A page in a content process that the content hints route labels (desertfox-content-hints.js, through the core's `share_content_pages`) runs the same session. Its targets carry no element: the route's frame script holds them, and a pick goes to it.
// A page hint key typed in a sidebar panel or the vertical strip runs the same page session over the sidebar's rows (`start_sidebar_page`, called by desertfox-sidebar.js). A link action there opens or copies the web address the row stands for, read here at the pick.
// In the print dialog the print dialog feature (desertfox-print-dialog.js) matches the binding and the page hint keys on its walk and calls `start_print` or `start_print_page`. A page hint key there runs `follow` only, over the dialog's controls and its preview.
// In the results of the address bar and the search bar, once the user moved into them, the popup walk (desertfox-popup-walk.js) matches them and calls `start_urlbar` or `start_urlbar_page`. A pick there is Firefox's own mouse pick of the result.

(function desertfox_browser_module_chrome_hints(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the chrome hints feature failed to load: ${error}`);
    }
    return;
  }
  define(core);

  function define(core) {
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    const HTML = "http://www.w3.org/1999/xhtml";
    const HOST_CLASS = "desertfox-chrome-hints";
    const DOORHANGER_ID = "notification-popup";
    // Bounds so that a session's targets fit a few messages of the from-module list, which keeps only its newest 16.
    const MAX_TARGETS = 400;
    const PART_BYTES = 3000;
    // CHROME_HINT_MAX_PARTS of the protocol.
    const MAX_PARTS = 32;
    // Two letters, the smallest alphabet hint_letters allows, give make_labels its longest labels: one letter per halving of the targets. A late read makes labels for the targets before it and after it.
    const MAX_LABEL_CHARS = Math.ceil(Math.log2(2 * MAX_TARGETS));
    const MAX_EARLY_KEYS = 16;
    // CHROME_HINT_TEXT_CHARS and MAX_CHROME_HINT_TEXT_PARTS of the protocol. A text past the parts is left out, and text mode skips its target.
    const MAX_TEXT_CHARS = 64;
    const MAX_TEXT_PARTS = 6;
    // After a character that left one match picked it, the rest of the typed word still arrives: its letters are dropped this long, as on a page.
    const TEXT_PICK_GRACE_MS = 300;
    // The extension answers a collect with its first labels within this, or the session ends: a dead extension must not keep the keys.
    const FIRST_DRAW_MS = 2000;
    // A target that moved further than this since its label was drawn is not picked: the label no longer marks it.
    const MOVED_PX = 2;
    const MIN_SIDE_PX = 4;
    const NAMED_KEYS = new Set(["Backspace", "Enter", "Tab"]);
    const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "OS", "CapsLock", "Dead", "Unidentified", "Process"]);
    const COLOR = /^#[0-9a-fA-F]{3,8}$/;
    const COLOR_ROLES = ["primary", "bg_core", "fg_core"];
    // The alphabet the hint_letters setting allows: any key but a blank and "/".
    const LABEL = /^[^\s/]+$/u;
    const KEY_OWNER = "chrome_hints";
    // The class of a layer over one of Firefox's own pages. The status bar shows HINT while one is in the window.
    const PAGE_HOST_CLASS = "desertfox-page-hints";
    // Holds the window's keys while the first keys of a binding wait for the rest, so the popup walk leaves the next key alone.
    const PREFIX_OWNER = "chrome_hints.prefix";
    // Holds the window for the one Enter a tree pick types, apart from KEY_OWNER so its release never drops the hold of a session or start that began meanwhile.
    const TYPED_OWNER = "chrome_hints.typed";
    // A start token lives this long. Its key holds the window's keys meanwhile, as a session does.
    const START_TOKEN_MS = 3000;
    // How long after a `hint.browser` binding typed in a page a plain collect may label a control that grants. The key goes to the content script, and its start comes back in well under this.
    const START_KEY_MS = 1000;
    // The keys of a binding typed in a page count as one only when each follows the one before within this.
    const BINDING_GAP_MS = 3000;
    const ESCAPE = "<Escape>";
    const BROWSER = "navigator:browser";
    const LIBRARY = "Places:Organizer";
    const PAGE_INFO = "Browser:page-info";
    // The "what should Firefox do with this file" window has no `windowtype`, so `window_type` names it by its address.
    const FILE_HANDLER = "file-handler";
    const FILE_HANDLER_URL = "chrome://mozapps/content/downloads/unknownContentType.xhtml";
    const WATCHED_TYPES = new Set([BROWSER, LIBRARY, PAGE_INFO, FILE_HANDLER]);
    // The controls of a dialog, the Library and Page Info. No text field is one: a label never types into a field.
    const CONTROLS = "button, toolbarbutton, checkbox, radio, menulist:not([editable]), menu, label.text-link, moz-button, moz-checkbox, moz-toggle, moz-radio, input[type=checkbox], input[type=radio], input[type=button], input[type=submit]";
    // The rows of the Library's downloads list and of the downloads panel.
    const DOWNLOAD_ROWS = "#downloadsListBox > richlistitem";
    const PROMPT_URL = "chrome://global/content/commonDialog.xhtml";
    const PREFERENCES_DIALOGS = "chrome://browser/content/preferences/dialogs/";
    // The external protocol prompt opens an application with a URL the page chose. The client certificate prompt sends the user's certificate to the site.
    const EXTERNAL_PROTOCOL_URL = "chrome://mozapps/content/handling/permissionDialog.xhtml";
    const CLIENT_CERT_URL = "chrome://pippki/content/clientauthask.xhtml";
    // The Exceptions dialog and the site permissions dialog (Settings for location, camera and the rest) change what sites may do.
    const PERMISSION_LIST_URLS = new Set([`${PREFERENCES_DIALOGS}permissions.xhtml`, `${PREFERENCES_DIALOGS}sitePermissions.xhtml`]);
    const PRINT_URL = "chrome://global/content/print.html";
    const SANITIZE_URL = "chrome://browser/content/sanitize_v2.xhtml";
    // Manage Data (Remove All, Remove Selected, Save Changes) deletes cookies and site storage for good. Its Remove Selected confirm opens as a native window gB never labels, so that row is a guard only.
    const SITE_DATA_URLS = [`${PREFERENCES_DIALOGS}siteDataSettings.xhtml`, `${PREFERENCES_DIALOGS}siteDataRemoveSelected.xhtml`];
    const BOOKMARK_PROPERTIES_URL = "chrome://browser/content/places/bookmarkProperties.xhtml";
    // What a pick of a control in these dialogs waits on (`grants`).
    // Print: Print sends the page to a printer or opens a save picker. Clear recent history: its accept button deletes data for good. The file window: its accept button runs the file with an app or saves it, and Remember stores the choice for good.
    // Each row lists what clicks at once, as the PANELS rows do. Any other control waits, so a control a later Firefox adds waits too. Bookmark properties changes nothing that is lost, so nothing there waits.
    const PRINT_AT_ONCE_INPUTS = new Set(["text", "number", "radio", "checkbox"]);
    const DIALOG_WAITS = new Map([
      [PRINT_URL, (element) => !(["select", "summary", "moz-segmented-control-item"].includes(element.localName) || (element.localName === "input" && PRINT_AT_ONCE_INPUTS.has(element.getAttribute("type") ?? "text")) || element.id === "cancel-button")],
      [SANITIZE_URL, (element) => !(["checkbox", "menulist"].includes(element.localName) || element.getAttribute("dlgtype") === "cancel" || element.id === "sanitizeDialogClose")],
      [FILE_HANDLER_URL, (element) => !(["radio", "menulist"].includes(element.localName) || element.getAttribute("dlgtype") === "cancel" || element.id === "chooseButton")],
      ...SITE_DATA_URLS.map((url) => [url, (element) => !(["searchBox", "sitesList"].includes(element.id) || element.getAttribute("dlgtype") === "cancel")]),
      [BOOKMARK_PROPERTIES_URL, () => false],
    ]);
    // Controls beyond CONTROLS that a dialog's labels take. A text field there still never types: its pick only focuses it, as on a page.
    const DIALOG_CONTROLS = new Map([[PRINT_URL, "select, summary, input[type=number], input[type=text], moz-segmented-control-item"]]);
    // A subdialog's address without its query, which Firefox adds to some.
    const dialog_url = (doc) => String(doc?.documentURI ?? "").split(/[?#]/)[0];
    // The dialogs in a `dialogFrame` that get labels. Any other stays unlabelled, so a new grant dialog in a later Firefox gets no one-key pick.
    // A tab prompt names its kind on its dialog element once loaded (CommonDialog.sys.mjs). One with no kind yet gets no labels, since `grants` reads that kind.
    function labelled_dialog(doc) {
      const url = dialog_url(doc);
      if (url.startsWith(PREFERENCES_DIALOGS) || url === EXTERNAL_PROTOCOL_URL || url === CLIENT_CERT_URL || DIALOG_WAITS.has(url)) return true;
      return url === PROMPT_URL && prompt_kind(doc).startsWith("prompt:");
    }
    // A dialog where a pick can grant, so the user's typed label must name it. The settings sub-dialogs hold prefs only, bar the two permission lists and the site data dialogs.
    const grant_dialog = (doc) => labelled_dialog(doc) && (!dialog_url(doc).startsWith(PREFERENCES_DIALOGS) || PERMISSION_LIST_URLS.has(dialog_url(doc)) || SITE_DATA_URLS.includes(dialog_url(doc)));
    const prompt_kind = (doc) => doc.getElementById("commonDialog")?.getAttribute("windowtype") ?? "";

    // Where the targets of the window sit. Each row is a root and what to take under it. A root missing in this Firefox is skipped.
    // A tab group's label is a button: a click folds or unfolds the group.
    const TAB_STRIP_TAKE = "tab.tabbrowser-tab, toolbarbutton, .tab-group-label";
    const WINDOW_GROUPS = [
      { root: "#nav-bar", take: "toolbarbutton" },
      { root: "#TabsToolbar", take: TAB_STRIP_TAKE },
      // With `sidebar.verticalTabs` on, the strip sits here and #TabsToolbar holds no tab.
      { root: "#vertical-tabs", take: TAB_STRIP_TAKE },
      { root: "#PersonalToolbar", take: "toolbarbutton" },
      { root: "#toolbar-menubar", take: "menubar > menu" },
      { root: "#sidebar-button", take: "" },
      { root: "sidebar-main", take: "moz-button, button", shadow: true },
      // `deep`: the bar's close button sits in its shadow root.
      { root: "notification-message", take: ".notification-button, .notification-link, moz-button.close", deep: true },
    ];
    // The site panels. Their navigation, back buttons and drop-downs only open a view or a menu. The tracking protection toggles, Clear cookies and site data, Remove certificate exception, the exception remove buttons and the Smartblock toggles all wait.
    const SITE_PANEL_TAKE = "toolbarbutton, button, moz-button, moz-toggle, menulist";
    const SITE_PANEL_AT_ONCE_IDS = new Set([
      "trustpanel-popup-connection",
      "trustpanel-blocker-see-all",
      "trustpanel-privacy-link",
      "trustpanel-clear-cookies-button",
      "trustpanel-clear-cookie-cancel",
      "trustpanel-siteinformation-morelink",
      "identity-popup-security-button",
      "identity-popup-more-info",
      "protections-popup-info-button",
      "protections-popup-report-broken-site-button",
      "protections-popup-settings-button",
      "protections-popup-show-report-button",
    ]);
    function site_panel_at_once(element) {
      return element.localName === "menulist" || SITE_PANEL_AT_ONCE_IDS.has(element.id) || has_class(element, "subviewbutton-back") || has_class(element, "moz-button-subviewbutton-nav") || has_class(element, "protections-popup-category") || /^protections-popup-\w+View-settings-button$/.test(element.id);
    }
    // The bookmark panel's Remove bookmark button waits. Its Done button, folder and tag expanders, New Folder button and the show-for-new-bookmarks checkbox change nothing that is lost.
    const BOOKMARK_PANEL_AT_ONCE = new Set(["editBookmarkPanelDoneButton", "editBMPanel_foldersExpander", "editBMPanel_tagsSelectorExpander", "editBMPanel_newFolderButton", "editBookmarkPanel_showForNewBookmarks"]);
    // The tab group editor's Delete group, Ungroup tabs and Save and close group wait. The rest only add a tab, move the group, copy its links or pick a color. A swatch's radio input is hidden, so its label is the target.
    const TAB_GROUP_AT_ONCE = new Set(["tabGroupEditor_addNewTabInGroup", "tabGroupEditor_moveGroupToNewWindow", "tabGroupEditor_copyAllLinks", "tab-group-editor-button-cancel", "tab-group-editor-button-create", "tab-group-cancel-suggestions-button", "tab-group-suggestions-load-cancel"]);

    // The panels whose rows get labels. Labels go inside the panel's own DOM, because a popup is a surface of its own that a layer of the window does not cover.
    // `layer_in`: where in the shown view the labels go, when not the view itself. Firefox reads the doorhanger panel's first child as a prompt, so its labels go inside the prompt shown.
    // `user_start_only`: only the binding typed in the panel labels it, never a request alone, because a pick there opens a downloaded file. The panel takes the focus, so no page hears the binding meanwhile.
    // `find`: a panel with no id of its own. `view_ok`: a panel Firefox shares between views, labelled only while one of these shows.
    // `at_once`: a panel that can grant, clear or delete. Its controls this names click at once, and every other control waits for Enter (`grants`).
    const PANELS = [
      { id: "appMenu-popup", take: "toolbarbutton, button" },
      { id: DOORHANGER_ID, take: "moz-button, button, toolbarbutton, checkbox, menulist, label.text-link", layer_in: (view) => [...view.children].find((child) => child.localName === "popupnotification" && !child.hidden) },
      { id: "downloadsPanel", take: "richlistitem, button, moz-button, toolbarbutton", user_start_only: true },
      // An extension's button runs it, which can give it access to the page (activeTab). That is the pick the nav bar's buttons already make at once.
      { id: "unified-extensions-panel", take: "toolbarbutton, moz-button" },
      { id: "trustpanel-popup", take: SITE_PANEL_TAKE, at_once: site_panel_at_once },
      { id: "identity-popup", take: SITE_PANEL_TAKE, at_once: site_panel_at_once },
      { id: "protections-popup", take: SITE_PANEL_TAKE, at_once: site_panel_at_once },
      // The Allow menus of this panel open with a pick, and the user's own key chooses in them. Every remove button and any other control waits.
      { id: "permission-popup", take: "toolbarbutton, button, menulist", at_once: (element) => element.localName === "menulist" },
      // The panel opens with the name field focused, so a start waits until the user leaves the field.
      { id: "editBookmarkPanel", take: "button, moz-button, toolbarbutton, menulist, checkbox", at_once: (element) => element.localName === "menulist" || BOOKMARK_PANEL_AT_ONCE.has(element.id) },
      { id: "tab-group-editor", find: (doc) => doc.querySelectorAll("#tab-group-editor > panel.tab-group-editor-panel")[0], take: "toolbarbutton, moz-button, button, label.tab-group-editor-swatch, moz-visual-picker-item", at_once: (element) => has_class(element, "tab-group-editor-swatch") || element.localName === "moz-visual-picker-item" || TAB_GROUP_AT_ONCE.has(element.id) },
      // A pick opens a tool in the sidebar, which loses nothing.
      { id: "sidebar-tools-overflow", take: "moz-button" },
      // The all-tabs panel is one view of Firefox's shared widget panel, which other views use too.
      { id: "customizationui-widget-panel", take: "toolbarbutton, button", view_ok: (view) => view.id.startsWith("allTabsMenu-") },
    ];

    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");

    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
    const enabled_by_pref = () => {
      try {
        return Services.prefs.getBoolPref(ENABLED_PREF, false);
      } catch (_) {
        return false;
      }
    };
    const json_bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
    const parse_json = (text) => {
      try {
        return JSON.parse(text);
      } catch (_) {
        return undefined;
      }
    };

    // Target ids count up for the life of the process, so an id from an older session never names a target of a newer one.
    let next_target_id = 1;
    let session = null;

    // ---- Collect.

    // A dialog's buttons sit in its closed shadow root, which chrome code may open.
    const shadow_of = (element) => element?.openOrClosedShadowRoot ?? element?.shadowRoot ?? null;
    const box_of = (element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    };
    const big_enough = (box) => box.width >= MIN_SIDE_PX && box.height >= MIN_SIDE_PX;
    const within = (box, area) => box.left + box.width / 2 >= area.left && box.left + box.width / 2 <= area.left + area.width && box.top + box.height / 2 >= area.top && box.top + box.height / 2 <= area.top + area.height;

    // A tab scrolled out of the strip, or a button under another, is not what the user sees at its box. The hit test goes down through each shadow root and back up through each host.
    function shows_at_its_box(doc, element, box) {
      let hit = doc.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      while (shadow_of(hit)) {
        const deeper = shadow_of(hit).elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        if (!deeper || deeper === hit) break;
        hit = deeper;
      }
      // A slotted node sits under the slot it is assigned to, as drawn: the label of a nav link is a light child of its host, drawn inside the link in the host's shadow root.
      for (let node = hit; node; node = node.assignedSlot ?? node.parentNode ?? node.host) if (node === element) return true;
      return false;
    }

    // The text that typed hint text matches, as a page's hints read it: the shown text, else the accessible name. A field's own text is what the user typed, so a field has only its name.
    // Cut and stripped of control and format characters before it leaves, since a bidi mark would reorder what the user sees.
    function text_of(element, field = core.is_field(element)) {
      const named = [element.getAttribute?.("aria-label"), element.getAttribute?.("label"), element.getAttribute?.("tooltiptext"), element.getAttribute?.("title"), element.getAttribute?.("placeholder")];
      const own = field ? [] : [element.innerText ?? element.textContent, ["button", "submit", "reset"].includes(element.type) ? element.value : undefined];
      for (const raw of [...own, ...named]) {
        const text = clean_text(raw);
        if (text !== undefined) return text;
      }
      return undefined;
    }
    function clean_text(raw) {
      if (typeof raw !== "string") return undefined;
      const text = [...raw.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim()].slice(0, MAX_TEXT_CHARS).join("").trim();
      return text === "" ? undefined : text;
    }

    // The fixed action of each target: a tab is selected, a sidebar row clicks its own link (never its delete or close button), a menu, a drop-down or a bookmarks folder opens, a download row is chosen as a click on it would, a radio is chosen, a text field of a page takes the focus,
    // a part of a row in the address bar's results is picked as a mouse pick does, a button runs its command or is clicked.
    function kind_of(element) {
      if (element.localName === "tab") return "tab";
      if (element.localName === "sidebar-tab-row") return "row";
      if (element.localName === "browser" && element.classList.contains("printPreviewBrowser")) return "preview";
      if (core.is_field(element)) return "field";
      if (element.localName === "richlistitem" && element.parentNode?.id === "downloadsListBox") return "download";
      if (element.localName === "radio") return "radio";
      if (element.localName === "menu" || element.localName === "menulist" || (element.localName === "toolbarbutton" && element.getAttribute("type") === "menu")) return "menu";
      if (urlbar_row_of(element)) return "urlbar_pick";
      return "button";
    }

    // A XUL button that runs a <command> is as enabled as that command. Its own `disabled` can be stale: the reload button keeps one while Reload works.
    const command_of = (element) => (element.namespaceURI !== HTML && element.hasAttribute("command") ? element.ownerDocument.getElementById(element.getAttribute("command")) : null);
    function usable(element) {
      const command = command_of(element);
      const disabled = command ? command.hasAttribute("disabled") && command.getAttribute("disabled") !== "false" : element.disabled || element.getAttribute("disabled") === "true";
      return !element.hidden && !disabled && element.checkVisibility();
    }

    function window_targets(win) {
      const doc = win.document;
      const view = { left: 0, top: 0, width: win.innerWidth, height: win.innerHeight };
      const found = [];
      const seen = new Set();
      for (const group of WINDOW_GROUPS) {
        for (const root of doc.querySelectorAll(group.root)) {
          const scope_root = group.shadow ? root.shadowRoot : root;
          if (!scope_root) continue;
          const elements = group.take === "" ? [root] : group.deep ? [...deep_all(scope_root, group.take), ...(shadow_of(root) ? deep_all(shadow_of(root), group.take) : [])] : [...scope_root.querySelectorAll(group.take)];
          for (const element of elements) {
            if (seen.has(element) || !usable(element)) continue;
            seen.add(element);
            const box = box_of(element);
            if (!big_enough(box) || !within(box, view) || !shows_at_its_box(doc, element, box)) continue;
            found.push({ element, box, place: "window" });
          }
        }
      }
      return found;
    }

    // The view a multi-view panel shows: PanelMultiView marks it `visible`, and its other views still pass checkVisibility. Two can show for a moment while it slides, and the newest is last.
    function shown_view(panel) {
      const views = [...panel.querySelectorAll("panelview")].filter((view) => view.hasAttribute("visible") && view.checkVisibility() && big_enough(box_of(view)));
      return views.at(-1) ?? panel;
    }

    const panel_of = (doc, row) => row.find?.(doc) ?? doc.getElementById(row.id);
    const open_panels = (doc) => PANELS.map((row) => ({ panel: panel_of(doc, row), row })).filter(({ panel, row }) => panel?.state === "open" && (!row.view_ok || row.view_ok(shown_view(panel))));

    function panel_targets(panel, row) {
      const view = shown_view(panel);
      const area = box_of(view);
      const found = [];
      for (const element of view.querySelectorAll(row.take)) {
        if (!usable(element)) continue;
        const box = box_of(element);
        if (big_enough(box) && within(box, area)) found.push({ element, box, place: "panel" });
      }
      const layer_in = row.layer_in ? row.layer_in(view) : view;
      return { view: layer_in, found: layer_in ? found : [] };
    }

    // The elements under `root` that match, in its shadow roots too.
    function deep_all(root, selector) {
      const found = [...root.querySelectorAll(selector)];
      for (const element of root.querySelectorAll("*")) {
        const shadow = shadow_of(element);
        // A control that matched holds its own button or input in its shadow root, which would get a second label.
        if (shadow && !element.matches(selector)) found.push(...deep_all(shadow, selector));
      }
      return found;
    }

    // An element's box in its window's own pixels. A dialog's or a page's document sits in frames of the window, so each frame's place adds up. A page's own pixels are scaled by its zoom, so each hop scales the box before it adds the frame's place.
    const window_box = (win, element) => mapped_box(win, element.ownerDocument, box_of(element));
    function mapped_box(win, from_doc, box) {
      let doc = from_doc;
      while (doc && doc !== win.document) {
        const context = doc.defaultView?.browsingContext;
        const frame = context?.embedderElement;
        if (!frame) break;
        // Gecko gives a frame its parent's zoom, and both share one pixel scale then, so only the difference between the two scales the box.
        const zoom = (context.fullZoom ?? 1) / (frame.ownerDocument?.defaultView?.browsingContext?.fullZoom ?? 1);
        const outer = frame.getBoundingClientRect();
        box.left = box.left * zoom + outer.left + (frame.clientLeft ?? 0);
        box.top = box.top * zoom + outer.top + (frame.clientTop ?? 0);
        box.width *= zoom;
        box.height *= zoom;
        doc = frame.ownerDocument;
      }
      return box;
    }

    // The controls of a dialog's document or of the Library or Page Info, labelled in the window's own layer.
    const control_targets = (win, doc) => visible_targets(win, [...deep_all(doc, `${CONTROLS}${DIALOG_CONTROLS.has(dialog_url(doc)) ? `, ${DIALOG_CONTROLS.get(dialog_url(doc))}` : ""}`), ...doc.querySelectorAll(DOWNLOAD_ROWS)]);

    // Those of `elements` the user sees at their box in the window, each once.
    function visible_targets(win, elements) {
      const view = { left: 0, top: 0, width: win.innerWidth, height: win.innerHeight };
      const found = [];
      const seen = new Set();
      for (const element of elements) {
        if (seen.has(element) || !usable(element)) continue;
        seen.add(element);
        const inner = box_of(element);
        if (!big_enough(inner) || !shows_at_its_box(element.ownerDocument, element, inner)) continue;
        const box = window_box(win, element);
        if (within(box, view)) found.push({ element, box, place: "window" });
      }
      return found;
    }

    // ---- Firefox's own pages in this process: the allowlist and what a session there labels.

    // By about: name, what a pick there waits for Enter on (`grants`) and what never gets a label (`never`). Any other about: page keeps the key taker's notice, so a page a later Firefox adds stays unlabelled.
    // about:addons: the controls that grant an add-on more (private windows, sites with restrictions, its optional permissions, enabling it) and Remove. about:config: every write to a pref, and the risk warning's button is the user's own consent.
    // about:downloads: the rules of the downloads list in `grants`.
    // about:firefoxview: the dismiss button of a row closes an open tab, forgets a closed tab for good or dismisses a synced tab. Its sync button starts tab sync, its history and chat menus' delete items remove a page or a chat for good and a device item sends a tab to another device. about:unloads: Unload discards a tab and its page state.
    // about:support, about:profiles, about:processes and about:debugging: every control there can restart, delete or end something (Refresh Firefox, Clear startup cache, a profile's Launch, Set as default and Remove, a process's kill button, connecting a device), so every click there waits for Enter, whatever the element. A focus and a link action (a new tab, a copy) run at once.
    const ADDON_GRANT_INPUTS = new Set(["private-browsing", "quarantined-domains-user-allowed"]);
    // Enabling an add-on again (toggle-disabled), undoing its removal and always activating a plugin each give back what it may do, with no prompt from Firefox.
    const ADDON_GRANT_ACTIONS = new Set(["remove", "toggle-disabled", "undo", "always-activate"]);
    // Menu items of a Firefox View row that delete a page from history or a chat, with no undo.
    const FXVIEW_DELETE_ITEMS = new Set(["firefoxview-history-context-delete", "firefoxview-chat-context-delete"]);
    // A control that runs at once on the pages that write files, send reports or restart Firefox: a text field, a checkbox, a radio or a plain web link. Every other control there waits for Enter.
    const is_free_control = (element) => core.is_field(element) || element.matches("input[type=checkbox], input[type=radio]") || (web_address(element) !== undefined && !element.hasAttribute("download"));
    // about:memory writes files and opens file pickers, about:crashes sends reports to Mozilla and deletes them, and about:profiling restarts the browser from a menu item (`panel-item`, which only this page's row adds to the labelled controls).
    const WAITS_UNLESS_FREE = { grants: (element) => !is_free_control(element) };
    // about:about lists the pages Firefox shows there, which leaves out the pages that crash a process. A link to one would crash it on Enter with no prompt, so it never gets a label if a later Firefox lists it.
    const CRASH_PAGE_LINK = /^about:crash(?:parent|content|gpu|extensions)(?:[?#]|$)/i;
    const CACHE_LINK = /^about:cache(?:-entry)?(?:[?#]|$)/i;
    const CACHE_PAGE = { own_principal: true, silent: () => true, grants: (element) => !(is_free_control(element) || (element.localName === "a" && CACHE_LINK.test(element.getAttribute("href") ?? ""))) };
    const PAGE_HINT_PAGES = {
      preferences: {},
      settings: {},
      downloads: {},
      firefoxview: {
        grants: (element) => closest_of(element, (at) => has_class(at, "dismiss-button")) !== null || element.getAttribute("data-action") === "sync-tabs-disabled" || closest_of(element, (at) => at.localName === "panel-item" && (FXVIEW_DELETE_ITEMS.has(at.getAttribute("data-l10n-id")) || at.hasAttribute("device-id"))) !== null,
      },
      opentabs: {},
      policies: {},
      unloads: {
        grants: (element) => element.id === "button-unload",
      },
      telemetry: {},
      support: { grants: () => true },
      profiles: { grants: () => true },
      processes: { grants: () => true },
      debugging: { grants: () => true },
      // A memory tree row (`.hasKids`) toggles at once. Only a button sends its text: every other target there can be named after an open page's address.
      memory: { grants: (element) => WAITS_UNLESS_FREE.grants(element) && !element.matches(".hasKids"), silent: (element) => element.localName !== "button" },
      crashes: WAITS_UNLESS_FREE,
      profiling: { ...WAITS_UNLESS_FREE, also_controls: "panel-item" },
      addons: {
        grants: (element) => (element.localName === "input" && ADDON_GRANT_INPUTS.has(element.name)) || closest_of(element, (at) => at.hasAttribute?.("permission-key") || at.hasAttribute?.("permission-all-sites") || ADDON_GRANT_ACTIONS.has(at.getAttribute?.("action"))) !== null,
      },
      config: {
        grants: (element) => element.localName === "button" && closest_of(element, (at) => at.id === "prefs") !== null,
        never: (element) => element.id === "warningButton",
      },
      // about:networking: Refresh, Resolve (a DNS lookup) and the two cache clears are buttons and wait. Its section tabs are plain divs.
      networking: { grants: (element) => element.localName === "button", also_controls: ".category" },
      // about:webrtc, about:logging and about:serviceworkers: a button there writes files, sends a profile to the profiler's server or unregisters a worker, so it waits. A fold of a webrtc section is a div that only shows or hides its table.
      // A link on about:serviceworkers is a worker's script address and one on about:logging is the uploaded profile's address, so neither sends its text.
      webrtc: { grants: (element) => WAITS_UNLESS_FREE.grants(element) && !element.matches(".fold-trigger"), also_controls: ".fold-trigger" },
      logging: { ...WAITS_UNLESS_FREE, silent: (element) => element.localName === "a" },
      serviceworkers: { ...WAITS_UNLESS_FREE, silent: (element) => element.localName === "a" },
      // about:cache lists the addresses of cached responses and about:cache-entry shows one as a hex dump, so no target there sends its text. Both hold links only, and a control a later Firefox adds waits for Enter.
      cache: CACHE_PAGE,
      "cache-entry": CACHE_PAGE,
      about: { never: (element) => CRASH_PAGE_LINK.test(element.getAttribute("href") ?? "") },
    };
    const ABOUT_NAME = /^about:([a-z]+(?:-[a-z]+)*)(?:[?#]|$)/i;
    const about_name = (address) => ABOUT_NAME.exec(String(address ?? ""))?.[1]?.toLowerCase();

    // Firefox runs a page it marks safe for untrusted content with a content principal of the page's own about: address, never the system principal. A web page's principal has the web's scheme and so never passes, and neither does a null principal.
    const has_own_principal = (principal, name) => principal?.isContentPrincipal === true && !principal.addonId && principal.schemeIs("about") && about_name(principal.spec) === name;

    // The allowlist's row for a document, only for a page of Firefox's own (the system principal, or the page's own about: principal on a row that says so). A page in a content process has no document in this process at all.
    function page_row(doc) {
      const name = about_name(doc?.documentURI);
      const row = name !== undefined && Object.hasOwn(PAGE_HINT_PAGES, name) ? PAGE_HINT_PAGES[name] : undefined;
      const principal = doc?.nodePrincipal;
      return row && (row.own_principal ? has_own_principal(principal, name) : principal?.isSystemPrincipal === true) ? row : undefined;
    }

    // The tab's page, when this file labels it.
    function page_document(browser) {
      if (!browser || browser.isRemoteBrowser) return undefined;
      const doc = browser.contentDocument;
      return page_row(doc) ? doc : undefined;
    }

    // The kind of the tab's page in a content process, when the content hints route labels it.
    const content_kind = (browser) => (browser?.isRemoteBrowser === true ? core.content_pages?.()?.labels(browser) : undefined);
    // Takes the route's session out of a page, so the end of the session or the mark that held it no longer clears it.
    function take_remote(page) {
      const remote = page?.remote;
      if (page) page.remote = undefined;
      return remote;
    }

    // Beside the dialog controls: a page's links and its newer link and button rows. Text fields too, which a pick focuses. The custom fields (moz-input-search, moz-select) are not matched, so their own input or select inside gets the label.
    const PAGE_CONTROLS = `${CONTROLS}, a[href], moz-box-button, moz-box-link, [role=button]`;
    const PAGE_FIELDS = "input, textarea, select";
    const LINKS = "a[href]";
    // What a page session takes besides its action (`page_hints.collect`), checked here because the protocol's text kind takes any text.
    const PAGE_FILTERS = ["links", "images", "buttons", "every", "prose", "inputs", "scrollable", "headings", "swipeable", "frames", "media", "draggable", "drop", "lists"];
    const RAPID_ACTIONS = ["background", "yank"];
    const LINK_ACTIONS = ["tab", "background", "yank", "window"];
    // What each filter of a page session may go with. The request names a filter only, and this module holds the selectors and tests below. Every other pair is refused whole, so a compromised extension cannot click a control with a filter meant for focus.
    const FOLLOW_FILTERS = ["links", "buttons", "every", "prose", "inputs"];
    // `frames` is the filter of `hint_frames`: it labels the page's frame elements, and goes with a focus, a hover and a copy of the frame's address.
    const FOCUS_FILTERS = ["inputs", "scrollable", "headings", "swipeable", "frames"];
    // The actions of `hx`. A double click and a download never run at once, whatever the target (see `pick`). A double click leaves links out, as on the web.
    const HOVER_FILTERS = ["links", "buttons", "every", "prose", "inputs", "frames"];
    const DOUBLE_CLICK_FILTERS = ["buttons", "every", "prose", "inputs"];
    const DOWNLOAD_FILTERS = ["links", "images"];
    const ALWAYS_ENTER_ACTIONS = ["double_click", "download"];
    // The action of `hint_context_menu`: a pick opens Firefox's own context menu at the target's center. It opens a menu and changes nothing, so it runs at once on any target, as a hover does.
    const CONTEXT_MENU_ACTION = "context_menu";
    const CONTEXT_MENU_FILTERS = [undefined, "links", "images", "buttons", "every", "prose", "inputs"];
    // The actions of `ht`: the module copies the target's text, markup or selector itself and fills no register. Every copy, links included, needs the user's own typed label (see `pick`).
    const TEXT_ACTIONS = ["copy_text", "copy_html", "copy_selector"];
    // `copy_image` is the picture copy of `ht`: an image already loaded on the page, drawn on a canvas and put on the clipboard as a PNG. It reads no address and fetches nothing.
    const IMAGE_ACTION = "copy_image";
    // The actions of `visual_hints`: a pick starts the module's own caret or visual mode on the element, and copies and changes nothing.
    const VISUAL_ACTIONS = ["caret", "visual"];
    const COPY_ACTIONS = ["yank", ...TEXT_ACTIONS, IMAGE_ACTION];
    // The action of `hint_inspect`: a pick on the frames filter opens the DevTools inspector on that frame element.
    const INSPECT_ACTION = "inspect";
    // The action of `hint_media_mode` (`;M`): a pick on the media filter starts the media mode with the picked element pinned.
    const MEDIA_MODE_ACTION = "media_mode";
    // The action of `item_mode` (`I`): a pick on the lists filter starts item mode on that list. The lists come from the item feature's row table (`core.item_lists()`).
    const ITEM_ACTION = "item";
    const MAX_COPY_BYTES = 65536;
    // The PNG of a picture is at most 8 MB, and the picture at most 16 million pixels, so a canvas never takes more than 64 MB.
    const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
    const MAX_IMAGE_PIXELS = 1 << 24;
    const PAGE_BUTTONS = "button, [role=button], moz-button, moz-box-button, input[type=button], input[type=submit], input[type=reset], input[type=image]";
    const PAGE_HEADINGS = "h1, h2, h3, h4, h5, h6, [role=heading]";
    const NO_OWN_TEXT = new Set(["script", "style", "noscript", "template", "textarea", "option", "title", "meta", "link", "head", "svg", "math", "text", "tspan", "desc", "defs", "datalist", "optgroup", "select"]);
    const PAGE_ROOTS = new Set(["html", "body"]);

    // A new tab or a copy takes only an address on the web, so no about:, chrome:, file:, place: or javascript: address leaves a page or a sidebar row.
    const on_the_web = (address) => (typeof address === "string" && /^https?:\/\/\S+$/i.test(address) ? address : undefined);
    const web_address = (element) => (element.localName === "a" ? on_the_web(element.href) : undefined);
    // An image's own web address, for the image filter of a hint session.
    const image_address = (element) => (element.localName === "img" ? on_the_web(element.currentSrc || element.src) : undefined);
    // A picture copy takes any loaded image, one with no web address too, because it reads the pixels the page already holds.
    const image_loaded = (element) => element.localName === "img" && element.complete === true && element.naturalWidth > 0 && element.naturalHeight > 0;
    // A frame's own web address. A `<browser>` holds the address it shows, an `iframe` the one it was told to load. The address of the frame's document is never read.
    const FRAME_ELEMENTS = "iframe, browser";
    // A key typed in an iframe of this process never reaches the module, which sees the keys of a tab's own document and of a `<browser>` in it. So a focus labels `<browser>` elements only: gF could not take the focus back from an iframe.
    const FOCUS_FRAMES = "browser";
    function frame_address(element) {
      let address;
      try {
        address = element.localName === "browser" ? element.currentURI?.spec : element.localName === "iframe" ? element.src : undefined;
      } catch (_) {
        return undefined;
      }
      return typeof address === "string" && /^https?:\/\/\S+$/i.test(address) ? address : undefined;
    }
    const target_address = (element, filter) => (filter === "images" ? image_address(element) : filter === "frames" ? frame_address(element) : web_address(element));

    // Every element under `root`, its shadow roots too. `deep_all` stops at a match, which suits a control and never `*`.
    function every_under(root) {
      const found = [];
      for (const element of root.querySelectorAll("*")) {
        found.push(element);
        const shadow = shadow_of(element);
        if (shadow) found.push(...every_under(shadow));
      }
      return found;
    }
    const has_own_text = (element) => !NO_OWN_TEXT.has(element.localName) && !element.hidden && [...element.childNodes].some((node) => node.nodeType === 3 && String(node.nodeValue).trim() !== "");
    // A wrapper whose one child says it all is no target.
    const every_target = (element) => !PAGE_ROOTS.has(element.localName) && (element.children.length !== 1 || has_own_text(element) || element.matches(`${PAGE_CONTROLS}, ${PAGE_FIELDS}`));
    function scroll_box(element) {
      if (PAGE_ROOTS.has(element.localName)) return false;
      const style = element.ownerDocument.defaultView.getComputedStyle(element);
      const scrolls = (overflow) => overflow === "auto" || overflow === "scroll" || overflow === "overlay";
      return (element.scrollHeight > element.clientHeight && scrolls(style.overflowY)) || (element.scrollWidth > element.clientWidth && scrolls(style.overflowX));
    }
    // A scroll-snap box. A carousel that moves by transform has no scroll for `j` and `k` to move, so it stays out.
    const swipe_box = (element) => element.ownerDocument.defaultView.getComputedStyle(element).scrollSnapType !== "none";
    // The elements a filter of `hf` names. `focus` never clicks, so its targets are boxes and headings besides the fields.
    function filtered_elements(doc, action, filter) {
      if (filter === "buttons") return deep_all(doc, PAGE_BUTTONS);
      if (filter === "inputs") return deep_all(doc, PAGE_FIELDS).filter((element) => !(element.localName === "input" && element.type === "hidden") && (element.matches(CONTROLS) || core.is_field(element)));
      if (filter === "headings") return deep_all(doc, PAGE_HEADINGS).filter((element) => clean_text(element.innerText ?? element.textContent) !== undefined);
      if (filter === "prose") return every_under(doc).filter(has_own_text);
      if (filter === "every") return every_under(doc).filter(every_target);
      return every_under(doc).filter((element) => scroll_box(element) || (filter === "swipeable" && swipe_box(element)));
    }

    // `follow` and an unfiltered `context_menu` label the controls, the links and the text fields, or with the `links` filter every link. The images filter labels the images. The other actions label only links to the web.
    function page_targets(win, doc, action, filter) {
      const row = page_row(doc);
      let elements;
      // `media` is the filter of `hint_media`, for a page in a content process (desertfox-content-hints.js). Firefox's own pages hold no video or audio of the web.
      if (filter === "media") elements = [];
      else if (filter === "lists") return list_targets(win, doc);
      else if (filter === "frames") elements = deep_all(doc, action === "focus" ? FOCUS_FRAMES : FRAME_ELEMENTS).filter((element) => action !== "yank" || frame_address(element) !== undefined);
      else if (filter === "images") elements = deep_all(doc, "img").filter((element) => (action === IMAGE_ACTION ? image_loaded(element) : image_address(element) !== undefined));
      else if (filter !== undefined && filter !== "links") elements = filtered_elements(doc, action, filter);
      else if (action === "follow" && filter === "links") elements = deep_all(doc, LINKS);
      else if (action === "follow" || action === CONTEXT_MENU_ACTION) elements = [...deep_all(doc, `${PAGE_CONTROLS}, ${PAGE_FIELDS}${row?.also_controls ? `, ${row.also_controls}` : ""}`).filter((element) => !element.matches(PAGE_FIELDS) || element.matches(CONTROLS) || core.is_field(element)), ...doc.querySelectorAll(DOWNLOAD_ROWS)];
      else elements = deep_all(doc, LINKS).filter((element) => web_address(element) !== undefined);
      return visible_targets(win, elements.filter((element) => !row?.never?.(element))).map((target) => (row?.silent?.(target.element) ? { ...target, silent: true } : target));
    }

    // A list can run far past the view, as about:config's does, so its label sits on the part that shows.
    function list_targets(win, doc) {
      const view = doc.defaultView;
      const found = [];
      for (const root of core.item_lists?.()?.lists(doc) ?? []) {
        if (root?.ownerDocument !== doc || !usable(root)) continue;
        const inner = box_of(root);
        const left = Math.max(0, inner.left);
        const top = Math.max(0, inner.top);
        const shown = { left, top, width: Math.min(view.innerWidth, inner.left + inner.width) - left, height: Math.min(view.innerHeight, inner.top + inner.height) - top };
        if (big_enough(shown)) found.push({ element: root, box: mapped_box(win, doc, shown), place: "window" });
      }
      return found;
    }

    // Firefox's own sidebar panels whose rows get labels, by exact address, so an add-on's sidebar (webext-panels.xhtml) and the XUL trees never do.
    // Their rows are `sidebar-tab-row`, with the page's own button for the row's main link in the row's shadow root.
    const SIDEBAR_HINT_PAGES = new Set(["chrome://browser/content/sidebar/sidebar-history.html", "chrome://browser/content/sidebar/sidebar-syncedtabs.html", "chrome://browser/content/sidebar/sidebar-opentabs.html"]);
    // The default bookmarks panel is a XUL tree, whose rows are no elements. By exact address, the id of the tree that gets labels.
    const SIDEBAR_TREE_PAGES = new Map([["chrome://browser/content/places/bookmarksSidebar.xhtml", "bookmarks-view"]]);
    const SIDEBAR_ROWS = "sidebar-tab-row, summary";
    const SIDEBAR_ROW_MAIN = "a#fxview-tab-row-main";

    // The open sidebar panel's document, when this file labels it.
    function sidebar_panel_document(win) {
      const doc = win.SidebarController?.browser?.contentDocument;
      const address = String(doc?.documentURI ?? "").replace(/[?#].*$/, "");
      return doc?.nodePrincipal?.isSystemPrincipal === true && (SIDEBAR_HINT_PAGES.has(address) || SIDEBAR_TREE_PAGES.has(address)) ? doc : undefined;
    }

    // A row's link is its pick. The row's delete and close buttons are never taken, so no pick removes anything. A group header folds, which changes nothing stored.
    const row_main = (row) => shadow_of(row)?.querySelector(SIDEBAR_ROW_MAIN) ?? null;

    // The web address a sidebar target stands for, read fresh at each call: a panel row's main link, a bookmarks tree row's node, a strip tab's page. A group header, a folder and the window's other controls have none.
    // The main link is read as a DOM property: the row element's own `url` is an expando that the module's sandbox does not see.
    function row_address({ element, tree_row }) {
      if (tree_row) return tree_row_same(tree_row) ? on_the_web(tree_row_node(tree_row.tree.view, tree_row.row)?.uri) : undefined;
      if (element?.localName === "sidebar-tab-row") return on_the_web(row_main(element)?.href);
      if (element?.localName === "tab") return on_the_web(element.linkedBrowser?.currentURI?.spec);
      return undefined;
    }

    // The rows of the panel that show at their place in the panel. Rows outside its view are rendered too, and a header folds.
    function sidebar_targets(win, doc) {
      const tree_id = SIDEBAR_TREE_PAGES.get(String(doc.documentURI ?? "").replace(/[?#].*$/, ""));
      if (tree_id !== undefined) return tree_targets(win, doc.getElementById(tree_id));
      const view = doc.defaultView;
      const area = { left: 0, top: 0, width: view.innerWidth, height: view.innerHeight };
      const rows = deep_all(doc, SIDEBAR_ROWS).filter((element) => within(box_of(element), area) && (element.localName !== "sidebar-tab-row" || row_main(element) !== null));
      return visible_targets(win, rows).map((target) => ({ ...target, silent: true }));
    }

    // ---- XUL tree rows: a row is no element, so a target holds the tree, the row index and the row's identity at the collect.

    // nsINavHistoryResultNode.RESULT_TYPE_SEPARATOR. A separator has nothing to pick.
    const TREE_SEPARATOR = 12;

    function tree_row_node(view, row) {
      if (!Number.isInteger(row) || row < 0 || row >= view.rowCount) return undefined;
      try {
        return view.nodeForTreeIndex(row) ?? undefined;
      } catch (_) {
        return undefined;
      }
    }

    // What names the row's node: its bookmark guid, else its address. The row index alone moves when a folder above it opens or closes.
    function tree_row_identity(view, row) {
      const node = tree_row_node(view, row);
      if (!node || node.type === TREE_SEPARATOR) return undefined;
      const identity = node.bookmarkGuid || node.uri;
      return typeof identity === "string" && identity !== "" ? identity : undefined;
    }

    // The row's text cell in the tree's own pixels, clipped to the rows' body, or undefined when no part of it shows.
    // The last row can be cut by the body, so it keeps the part that shows, and a part too small to label drops.
    function tree_row_box(tree, row, body_box) {
      const cell = tree.getCoordsForCellItem(row, tree.columns.getFirstColumn(), "text");
      const left = body_box.left + cell.x;
      const top = Math.max(body_box.top + cell.y, body_box.top);
      const bottom = Math.min(body_box.top + cell.y + cell.height, body_box.top + body_box.height);
      const box = { left, top, width: cell.width, height: bottom - top };
      return big_enough(box) ? box : undefined;
    }

    // The visible rows of `tree`, as targets with no element. `getLastVisibleRow` can name a row past the last one.
    function tree_targets(win, tree) {
      const view = tree?.view;
      if (!view || !tree.treeBody || !tree.columns || view.rowCount === 0) return [];
      const body_box = box_of(tree.treeBody);
      const window_view = { left: 0, top: 0, width: win.innerWidth, height: win.innerHeight };
      const found = [];
      const last = Math.min(tree.getLastVisibleRow(), view.rowCount - 1);
      for (let row = Math.max(tree.getFirstVisibleRow(), 0); row <= last; row++) {
        const identity = tree_row_identity(view, row);
        const inner = identity === undefined ? undefined : tree_row_box(tree, row, body_box);
        const box = inner && mapped_box(win, tree.ownerDocument, inner);
        if (box && within(box, window_view)) found.push({ tree_row: { tree, row, identity }, box, place: "window", silent: true });
      }
      return found;
    }

    // The target's row names the same node as at the collect, in a tree still in the document. A folder that opened or closed above it moves the index.
    // The view is read fresh each time: from the module's sandbox two reads of `tree.view` are not the same object, so the node alone says whether the row is the one that was labelled.
    const tree_row_same = ({ tree, row, identity }) => tree.isConnected && tree.view != null && tree_row_identity(tree.view, row) === identity;

    // Where the row shows now, so a label follows a tree that scrolled. Undefined once the row names another node.
    function tree_row_now(win, tree_row) {
      if (!tree_row_same(tree_row)) return undefined;
      const { tree, row } = tree_row;
      const inner = tree_row_box(tree, row, box_of(tree.treeBody));
      return inner && mapped_box(win, tree.ownerDocument, inner);
    }

    // A wheel scroll moves rows out of the body without changing which node sits at an index, so the row must also be in view.
    const tree_row_shown = (win, tree_row) => !win.closed && tree_row_same(tree_row) && tree_row.row >= tree_row.tree.getFirstVisibleRow() && tree_row.row <= tree_row.tree.getLastVisibleRow();

    // A row still in view can sit a row away from its label after a scroll, so a tree pick also checks the row against the box drawn for it.
    const tree_row_moved = (win, { tree_row, drawn }) => {
      const now = tree_row_shown(win, tree_row) ? tree_row_now(win, tree_row) : undefined;
      return !now || box_moved(drawn, now);
    };

    // Selects the row and types Enter into the focused tree, which opens a bookmark and toggles a folder as the user's own Enter does. The key goes out after this event, so the row is checked again then.
    // The window's keys are held while it goes out, so the sidebar's listener does not read the typed Enter as its own open key.
    function pick_tree_row(win, { tree_row }) {
      const { tree, row } = tree_row;
      tree.view.selection.select(row);
      tree.focus();
      const sent = core.type_key(win, "Enter", () => {
        const refusal = !tree_row_same(tree_row) ? "the row moved" : core.focused_element(win)?.ownerDocument !== tree.ownerDocument ? "the focus left the panel" : !core.hold_keys(win, TYPED_OWNER) ? `${core.keys_held_by(win)} holds the keys` : undefined;
        if (refusal) {
          core.log_once(`a picked tree row was not opened: ${refusal}`);
          return false;
        }
        win.setTimeout(() => core.release_keys(win, TYPED_OWNER), 0);
        return true;
      });
      return sent ? { ok: true } : { ok: false, error: "The row could not be opened here" };
    }

    // The vertical tab strip, with the focus in it: gB there labels the window's own controls, its tabs among them.
    const in_vertical_strip = (win, element) => win.gBrowser?.tabContainer?.verticalMode === true && element.closest?.("#tabbrowser-tabs") != null;

    const window_type = (win) => win.document?.documentElement?.getAttribute("windowtype") || (win.document?.documentURI === FILE_HANDLER_URL ? FILE_HANDLER : "");
    // Whether `node` sits under `root`, through the shadow roots between them: a doorhanger's focused button is inside its moz-button.
    function holds(root, node) {
      for (let at = node; at; at = at.parentNode ?? at.host) if (at === root) return true;
      return false;
    }

    // Where the focus sits in chrome, when it is a place this file labels: a tab's prompt or a settings sub-dialog (both a `dialogFrame`), an open panel this file labels, or the Library or Page Info.
    const in_dialog_frame = (win, doc) => doc !== win.document && !!doc.defaultView?.browsingContext?.embedderElement?.classList?.contains("dialogFrame");
    // Undefined with the focus in a page, whose content script takes the keys, or anywhere else.
    function chrome_place(win) {
      const type = window_type(win);
      if (type === LIBRARY || type === PAGE_INFO || type === FILE_HANDLER) return { doc: win.document };
      if (type !== BROWSER) return undefined;
      const focused = core.focused_element(win);
      const doc = focused?.ownerDocument;
      if (!doc) return undefined;
      if (doc !== win.document && doc === sidebar_panel_document(win)) return { doc, frame_win: doc.defaultView, sidebar: true };
      if (doc === win.document && in_vertical_strip(win, focused)) return { strip: true };
      if (in_dialog_frame(win, doc)) return labelled_dialog(doc) ? { doc, frame_win: doc.defaultView, ...(print_settings(doc) && { print: true }) } : undefined;
      // A panel view that slid in, such as the blocked-download view, can leave no element focused. The keys then go to the window's own document, under the open panel.
      const nothing_focused = focused === win.document.documentElement || focused === win.document.body;
      const opened = open_panels(win.document).find(({ panel }) => holds(panel, focused) || nothing_focused);
      if (opened) return { opened };
      const settings = previewed_settings(win, focused);
      return settings ? { doc: settings, frame_win: settings.defaultView, print: true } : undefined;
    }

    // The print dialog's settings, by its exact address and the system principal, so no page passes as it. desertfox-print-dialog.js owns its keys.
    function print_settings(doc) {
      try {
        return doc.documentURI === PRINT_URL && doc.nodePrincipal?.isSystemPrincipal === true;
      } catch {
        return false;
      }
    }

    // The settings document beside the preview browser `element`, by the structure Firefox builds: the preview's address is the source page's. Undefined for any other element and while the settings have not loaded.
    function previewed_settings(win, element) {
      if (element?.localName !== "browser" || !element.classList.contains("printPreviewBrowser") || element.ownerDocument !== win.document || element.isRemoteBrowser !== true) return undefined;
      const stack = element.parentElement;
      const preview = stack?.parentElement;
      if (!stack?.classList.contains("previewStack") || preview?.localName !== "print-preview") return undefined;
      const frame = [...(preview.parentElement?.children ?? [])].find((child) => child.localName === "browser" && child.classList.contains("dialogFrame"));
      const doc = frame?.contentDocument;
      return doc && print_settings(doc) && doc.defaultView?.browsingContext?.embedderElement === frame ? doc : undefined;
    }

    // The print dialog's preview of the page, beside the settings frame in the same dialog box: `<print-preview>` holds one preview browser per version, and its stack names the one it shows.
    function print_preview_of(doc) {
      const frame = doc.defaultView?.browsingContext?.embedderElement;
      const preview = [...(frame?.parentElement?.children ?? [])].find((child) => child.localName === "print-preview");
      const stack = preview?.querySelector(":scope > stack.previewStack");
      const shown = stack?.getAttribute("previewtype");
      return [...(stack?.children ?? [])].find((child) => child.localName === "browser" && child.classList.contains("printPreviewBrowser") && child.getAttribute("previewtype") === shown);
    }

    // The print dialog's labels: its controls and the preview, whose pick gives it the focus, so the scroll keys reach it.
    const print_targets = (win, doc) => {
      const preview = print_preview_of(doc);
      return [...control_targets(win, doc), ...(preview ? visible_targets(win, [preview]) : [])];
    };

    // A XUL menu holds the keys while it is open, so a session would fight it. Tooltips and the address bar's results are popups too, but hold no keys.
    function menu_open(doc) {
      for (const popup of doc.querySelectorAll("menupopup")) if (popup.state === "open" || popup.state === "showing") return true;
      return false;
    }

    // A field where a session would read what the user types: the address bar, the find bar, a tab-modal prompt, or a page no content script reaches.
    // `focused_element` stops at a page in another process, so the window's input state covers a field there.
    // A select in a labelled dialog is no field: Firefox opens the print dialog with its printer select focused, and gB must start there. A text field there still is one.
    function field_focused(win) {
      const focused = core.focused_element(win);
      const select_in_dialog = focused?.localName === "select" && in_dialog_frame(win, focused.ownerDocument) && labelled_dialog(focused.ownerDocument);
      return (core.is_field(focused) && !select_in_dialog) || core.ime_in_field(win);
    }

    // The window the request names, only when it is a browser window in front. A window that lost the focus between the key and the request gets no session.
    function window_for(window_id) {
      let win;
      try {
        win = ExtensionParent.apiManager.global.windowTracker.getWindow(window_id, null, false);
      } catch (_) {
        return { problem: "The window is gone" };
      }
      if (!win || win.closed || win.document?.documentElement?.getAttribute("windowtype") !== "navigator:browser") return { problem: "The window is gone" };
      if (Services.focus.activeWindow !== win) return { problem: "The window is not in front" };
      if (!core.may_act(win)) return { problem: "DesertFox cannot run in this window" };
      return { win };
    }

    // The theme colors as data: each a hex color or left out, so the sheet's own fallbacks show.
    function theme_text(colors_json) {
      const colors = colors_json === "" ? undefined : parse_json(colors_json);
      if (!is_record(colors)) return "";
      const block = (scheme) => (is_record(scheme) ? COLOR_ROLES.filter((role) => COLOR.test(scheme[role] ?? "")).map((role) => `--desertfox-${role.replace("_", "-")}: ${scheme[role]};`).join(" ") : "");
      return `:host { ${block(colors.dark)} }\n@media (prefers-color-scheme: light) { :host { ${block(colors.light)} } }`;
    }

    // ---- The layer: a host in the window document for the toolbars, and one inside the panel for its rows.

    // The theme goes in a constructed sheet: the DevTools toolbox and Storage documents ignore an inline style.
    // The layer takes no sheet of the extension's, so nothing the extension ships styles what it holds.
    function make_layer(doc, theme, fixed, host_class = HOST_CLASS) {
      const host = doc.createElementNS(HTML, "div");
      host.className = host_class;
      host.style.cssText = fixed ? "position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;" : "position: absolute; left: 0; top: 0; width: 0; height: 0; overflow: visible; pointer-events: none; z-index: 2147483647;";
      const root = host.attachShadow({ mode: "closed" });
      const box = doc.createElementNS(HTML, "div");
      box.className = "desertfox-hints";
      root.append(box);
      if (theme !== "") {
        const colors = new doc.defaultView.CSSStyleSheet();
        colors.replaceSync(theme);
        root.adoptedStyleSheets = [colors];
      }
      return { host, box };
    }

    // ---- The session.

    const send = (kind, args, on_reply = undefined) => {
      const sent = core.send(kind, args, on_reply);
      if (!sent.ok) core.log_once(`${kind} was not sent: ${sent.problem}`);
      return sent.ok;
    };

    // Runs each step that takes away what a session, a start or a confirm added. One failed step leaves the rest to run.
    function undo_all(owner) {
      for (const stop of owner.undo.splice(0)) {
        try {
          stop();
        } catch (error) {
          core.log_once(`a chrome hints cleanup step failed: ${error}`);
        }
      }
    }

    // Ends the session and takes away everything it added: the layers, the listeners and the timer. `tell` pushes the end to the extension, for an end the extension did not ask for.
    function end_session(tell) {
      const ended = session;
      if (!ended) return;
      session = null;
      if (ended.key_list_up) hide_key_list(ended);
      undo_all(ended);
      if (tell) send("chrome_hints.end", { session: ended.tag, ...(ended.ended_empty && { empty: 1 }) });
    }

    // `typed` is the key's event key and its token, as the start or the session took it.
    function push_key(typed, repeat = false) {
      session.seq++;
      session.last_token = typed.token;
      note_reload_key(session, typed.token);
      if (session.spelled_keys) note_typed(session, typed.token, repeat);
      drop_reading(session);
      send("chrome_hints.key", { session: session.tag, seq: session.seq, key: typed.key, token: typed.token, ...(session.read > 0 && { read: session.read }) });
    }

    const is_char_token = (token) => [...token].length === 1 && !/[\s\p{Cc}\p{Cf}]/u.test(token);
    // Whether `text` matches the typed `query` as text mode ranks it (`score_text` in src/shared/hints/rank.ts): every word of the query is in the text.
    const words_of = (text) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const matches_query = (query, text) => text !== undefined && words_of(query).every((word) => text.toLowerCase().includes(word));
    const has_texts = (owner) => [...owner.targets.values()].some((target) => target.text !== undefined);
    const matching = (owner, query) => [...owner.targets.values()].filter((target) => matches_query(query, target.text)).length;

    // A page session and a doorhanger session keep what the user's own keys typed, by the extension's picker (src/shared/hints/pick.ts): in label mode a letter that continues a drawn label is kept and Backspace takes one back,
    // and once `/` opened text mode (`text` is set) a character that still matches a target's text is kept, Backspace takes one back and on empty text goes back to labels. Anything else changes nothing.
    // A pick there must name the target of that label or text (`spelled`), so an extension that names another one clicks nothing. On a doorhanger this also stops keys typed for a toolbar label from picking Block or Not now once a prompt takes over the hint key.
    // A key the user holds, or one typed before the labels showed a while, pushes that while on, so a key counts only after a pause with labels shown.
    function note_typed(owner, token, repeat) {
      if (repeat || time_now(owner.win) < owner.counts_at) {
        owner.counts_at = time_now(owner.win) + LABELS_SEEN_MS;
        owner.counted_token = undefined;
        return;
      }
      owner.typed_at = time_now(owner.win);
      owner.counted_token = token;
      if (owner.text !== undefined) return note_text(owner, token);
      if (token === "<Backspace>") {
        owner.typed = owner.typed.slice(0, -1);
        return;
      }
      // The picker opens text mode only with texts to type against, and only an extension that runs hint mode keys has the picker.
      if (token === "/" && owner.picker_keys && has_texts(owner)) {
        owner.typed = "";
        owner.text = "";
        return;
      }
      if (!is_char_token(token)) return;
      const next = owner.typed + token.toLowerCase();
      if ([...owner.labels.values()].some((label) => label.startsWith(next))) owner.typed = next;
    }

    function note_text(owner, token) {
      // Taken at the key, so a draw that comes between Enter and the pick cannot move it.
      if (token === "<Enter>") owner.enter_active = owner.active;
      if (token === "<Backspace>") {
        owner.text = owner.text === "" ? undefined : owner.text.slice(0, -1);
        return;
      }
      const char = token === "<Space>" ? " " : token;
      if (char !== " " && !is_char_token(char)) return;
      if (matching(owner, owner.text + char) > 0) owner.text += char;
    }

    // The extension picks within a moment of the key that spelled the label.
    const SPELLED_MS = 2000;
    // A key counts toward a label only this long after the first labels show. A key typed before (one the extension asked to start with, or a tap meant for the page) never saw them.
    const LABELS_SEEN_MS = 300;
    const spelled = (owner, id) => (owner.text === undefined ? owner.typed !== "" && owner.labels?.get(id) === owner.typed : text_spelled(owner, id)) && time_now(owner.win) - owner.typed_at <= SPELLED_MS;
    // In text mode: the target's text matches what was typed, and the last key was Enter while it was drawn active or a character that left it the one match. Tab moves the active match in the extension alone, so Enter is the user's say on which.
    function text_spelled(owner, id) {
      if (!matches_query(owner.text, owner.targets.get(id)?.text)) return false;
      if (owner.counted_token === "<Enter>") return id === owner.enter_active;
      return (owner.counted_token === "<Space>" || is_char_token(owner.counted_token ?? "")) && owner.text.trim() !== "" && matching(owner, owner.text) === 1;
    }

    const ENDS = Symbol("ends");
    const TAKEN = Symbol("taken");

    // A key while labels hold the window: ENDS for Escape, a key the hint keymap binds to `mode.escape` or a key with Ctrl, Alt or Meta, TAKEN for a key it binds to `help.whichkey`, { key, token } to hand on, or undefined to leave it alone.
    // A key that is no letter and no hint key (an arrow, F5) goes on as if no labels showed. Plain Escape ends whatever the keymap says, so a session never keeps the window's keys while the extension is gone.
    // The key bound to `help.whichkey` is taken and the session shows the hint key list (see `show_key_list`), and the labels stay as on a page.
    function held_key(event, win) {
      const token = core.token_of(event);
      const op = token === null ? undefined : core.hint_mode_keys(win)?.get(token);
      const key = [...event.key].length === 1 || NAMED_KEYS.has(event.key) ? event.key : undefined;
      const ends = op === "escape" || event.key === "Escape";
      if (op === undefined && !ends && (event.ctrlKey || event.altKey || event.metaKey)) return ENDS;
      if (op === undefined && !ends && key === undefined) return undefined;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (ends) return ENDS;
      return op === "whichkey" ? TAKEN : { key, token };
    }

    // A session with labels up has no panel until the first draw, so a key before it shows nothing. An older extension sends no hint panel, and the key then does nothing.
    function show_key_list(owner) {
      if (owner.drawn_gen === 0) return;
      owner.key_list_up = true;
      core.show_root_list(owner.win, "hint");
    }

    function hide_key_list(owner) {
      owner.key_list_up = false;
      core.hide_root_list(owner.win);
    }

    // While a session runs, each letter and hint key in its window is the session's. Escape ends it here, so it works with no answer from the extension.
    // Tab and Shift-Tab in label mode turn the overlapping labels here, as on a page. In text mode they move the active match, which the extension alone knows.
    function on_key(event) {
      if (!session || !event.isTrusted || event.isComposing || MODIFIER_KEYS.has(event.key)) return;
      if (!core.may_act(session.win)) return end_session(false);
      const typed = held_key(event, session.win);
      if (typed === TAKEN) return show_key_list(session);
      // The session's listener stops the key before the which-key file's own close listener sees it, so the session closes the list.
      if (session.key_list_up) hide_key_list(session);
      if (typed === ENDS) return end_session(true);
      if (typed === undefined) return;
      if (session.drawn_gen === 0) {
        if (session.early_keys.length < MAX_EARLY_KEYS) session.early_keys.push(typed);
        return;
      }
      push_key(typed, event.repeat);
      if ((typed.token === "<Tab>" || typed.token === "<S-Tab>") && session.query === undefined) rotate_labels([session.layers.window, session.layers.panel], typed.token === "<S-Tab>");
    }

    // A character that left one match picked it while the rest of the word was still being typed: those letters are the grace's to drop.
    let grace = null;
    const start_grace = (win) => {
      grace = { win, until: time_now(win) + TEXT_PICK_GRACE_MS };
    };
    function grace_takes(win, event) {
      if (grace?.win !== win) return false;
      if (time_now(win) > grace.until) {
        grace = null;
        return false;
      }
      if (!event.isTrusted || event.ctrlKey || event.altKey || event.metaKey || [...event.key].length !== 1) return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      return true;
    }

    // ---- A start from chrome focus.

    // The one matcher of the `hint.browser` bindings: `bindings` are their key token lists from the state, `held` the tokens typed so far.
    // Returns whether to take the key, the tokens to hold next, and `done` once a whole binding is typed. A key that goes on no binding is tried alone, and Escape drops held keys.
    function match_binding(bindings, held, event) {
      const token = core.token_of(event);
      if (token === null) return { take: false, held };
      if (held.length > 0 && token === ESCAPE) return { take: true, held: [] };
      const step = (keys) => {
        const going = bindings.filter((binding) => keys.length <= binding.length && keys.every((key, index) => binding[index] === key));
        if (going.some((binding) => binding.length === keys.length)) return { take: true, held: [], done: true, keys };
        return going.length > 0 ? { take: true, held: keys } : undefined;
      };
      return step([...held, token]) ?? (held.length > 0 ? step([token]) : undefined) ?? { take: false, held: [] };
    }

    // The start the user's key asked for, while the extension answers: its token, its window and the keys typed meanwhile.
    let starting = null;

    function end_start() {
      const ended = starting;
      if (!ended) return;
      starting = null;
      undo_all(ended);
    }

    // The window's keys are held from the binding's last key on, so the labels' letters never reach the popup walk or the dialog.
    // `frame_win`: the dialog the binding was typed in, whose clicks stay in its own document.
    // `page`: the page of Firefox's own the hint key was typed on, with that key and its count. Its start asks with page_hints.want, and a refusal of it ends the start at once.
    // `quiet`: the extension asked for the token itself (`start_line`), so nothing is pushed.
    // `urlbar`: the bar whose results the binding was typed in.
    // `print_doc`: the settings of the print dialog the binding was typed in. Another tab can show a print dialog of its own, so a tab switch ends the start.
    function begin_start(win, { frame_win, page, urlbar, quiet, print_doc } = {}) {
      end_start();
      const token = 1 + Math.floor(Math.random() * 0x7ffffffe);
      starting = { win, token, made_at: Date.now(), early_keys: [], undo: [], page, urlbar, print_doc };
      if (!core.hold_keys(win, KEY_OWNER)) return end_start();
      starting.undo.push(() => core.release_keys(win, KEY_OWNER));
      for (const type of ["mousedown", "deactivate", "unload"]) listen(starting, win, type, end_start);
      if (frame_win) for (const type of ["mousedown", "unload"]) listen(starting, frame_win, type, end_start);
      if (page || print_doc) listen(starting, win, "TabSelect", end_start);
      if (page?.doc) for (const type of ["mousedown", "pagehide"]) listen(starting, page.doc.defaultView, type, end_start);
      const timer = win.setTimeout(end_start, START_TOKEN_MS);
      starting.undo.push(() => win.clearTimeout(timer));
      const refused = (reply) => !reply.ok && starting?.token === token && end_start();
      const asked = quiet ? true : page ? send("page_hints.want", { start: token, keys: page.keys, count: page.count }, refused) : send("chrome_hints.want", { start: token });
      if (!asked) end_start();
    }

    // The start the key taker calls for a hint key on a page this file labels. True when it asked the extension.
    function start_page({ window: win, browser, event, keys, count }) {
      if (event?.isTrusted !== true || typeof keys !== "string" || !Number.isInteger(count) || !core.may_act(win)) return false;
      const doc = page_document(browser);
      const kind = doc ? undefined : content_kind(browser);
      if ((!doc && !kind) || tabs_of(win)?.selectedBrowser !== browser) return false;
      begin_start(win, { page: { browser, inner: browser.innerWindowID, doc, kind, keys, count } });
      return starting?.win === win;
    }

    // The start of a typed `hint` line (`page_hints.start_line`), which has no key to ask by. The extension sends this request only from the run of a line its command line panel ended.
    // The module checks what a key press shows instead: the tab is the selected one of the window in front, and its page is one these hints label. The token goes back as the reply and is spent by the one `page_hints.collect`.
    // The line's panel closes as the line ends, and a field in it would refuse the start, so the start waits for the panel to go.
    const LINE_PANEL_ID = "desertfox-cmdline-panel";
    const LINE_PANEL_WAIT_MS = 1000;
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

    async function start_line({ tab_id }) {
      let tab = null;
      try {
        tab = ExtensionParent.apiManager.global.tabTracker.getTab(tab_id, null);
      } catch (_) {
        tab = null;
      }
      const win = tab && !tab.closing ? [...Services.wm.getEnumerator("navigator:browser")].find((each) => !each.closed && tabs_of(each)?.getTabForBrowser(tab.linkedBrowser) === tab) : undefined;
      if (!win) return { ok: false, error: "The tab that asked is gone" };
      if (!core.may_act(win)) return { ok: false, error: "The browser module may not act in this window" };
      await line_panel_closed(win);
      if (win.closed || !core.may_act(win) || Services.focus.activeWindow !== win || tabs_of(win).selectedTab !== tab) return { ok: false, error: "The tab that asked is no longer selected" };
      const browser = tab.linkedBrowser;
      const doc = page_document(browser);
      const kind = doc ? undefined : content_kind(browser);
      if (!doc && !kind) return { ok: false, error: "Hints do not run on this page" };
      begin_start(win, { page: { browser, inner: browser.innerWindowID, doc, kind, keys: "", count: 0 }, quiet: true });
      return starting?.win === win && starting.page.browser === browser ? { ok: true, value: String(starting.token) } : { ok: false, error: "Another feature holds the keys" };
    }

    // The sidebar's start for a `hint.browser` binding it matched itself with `match_binding`. In the sidebar panels and the vertical strip the sidebar's listener alone owns the binding: `on_free_key` leaves those places alone, so no listener order splits a binding or takes the `g` of the sidebar's `gg`.
    // Only the places `chrome_place` labels, so a panel or a strip the user left has no start, and only a binding the state lists.
    function start_sidebar({ window: win, event, keys }) {
      if (event?.isTrusted !== true || typeof keys !== "string" || !core.may_act(win)) return false;
      if (!core.chrome_hint_keys(win).some((binding) => binding.join(" ") === keys)) return false;
      const place = chrome_place(win);
      if (!(place?.sidebar || place?.strip) || field_focused(win)) return false;
      begin_start(win, { frame_win: place.frame_win });
      return starting?.win === win;
    }

    // The page tree's hint keys (`hint_keys`, paths of key tokens split on spaces), as token lists for `match_binding`, or none when the extension answers no page hint start. The tree is the state's raw data.
    const MAX_SIDEBAR_HINT_KEYS = 128;
    const MAX_HINT_KEY_TOKENS = 8;
    const MAX_HINT_KEY_CHARS = 256;
    function sidebar_page_keys(win) {
      if (typeof core.page_hints_wanted !== "function" || typeof core.scope_tree !== "function" || !core.page_hints_wanted(win)) return [];
      const paths = core.scope_tree(win)?.hint_keys;
      if (!Array.isArray(paths)) return [];
      const lists = paths.slice(0, MAX_SIDEBAR_HINT_KEYS).map((path) => (typeof path === "string" && path.length <= MAX_HINT_KEY_CHARS ? path.split(" ") : []));
      return lists.filter((tokens) => tokens.length > 0 && tokens.length <= MAX_HINT_KEY_TOKENS && tokens.every((token) => token !== ""));
    }

    // The sidebar's start for a page hint key it matched itself, in the places `start_sidebar` serves. The extension names the action, as for a page of Firefox's own, and `page_collect` labels the rows that action takes.
    function start_sidebar_page({ window: win, event, keys, count }) {
      if (event?.isTrusted !== true || typeof keys !== "string" || !Number.isInteger(count) || !core.may_act(win)) return false;
      if (!sidebar_page_keys(win).some((path) => path.join(" ") === keys)) return false;
      const place = chrome_place(win);
      if (!(place?.sidebar || place?.strip) || field_focused(win)) return false;
      begin_start(win, { page: { sidebar: true, doc: place.doc, keys, count } });
      return starting?.win === win;
    }

    // The print dialog's starts, for a key the print dialog feature matched on its own walk: the `g` of `gg` and of `gB` is the walk's there, so no listener order splits a binding.
    // `start_print` takes a `hint.browser` binding. `start_print_page` takes a page hint key, whose action the extension names, and `page_collect` runs only `follow` there.
    // Both run with the focus in the settings or on the preview, and neither from a text field.
    function print_place(win, event) {
      if (event?.isTrusted !== true || !core.may_act(win)) return undefined;
      const place = chrome_place(win);
      return place?.print && !field_focused(win) && !menu_open(win.document) ? place : undefined;
    }
    function start_print({ window: win, event, keys }) {
      const place = print_place(win, event);
      if (!place || typeof keys !== "string" || !core.chrome_hint_keys(win).some((binding) => binding.join(" ") === keys)) return false;
      begin_start(win, { frame_win: place.frame_win, print_doc: place.doc });
      return starting?.win === win;
    }
    function start_print_page({ window: win, event, keys, count }) {
      const place = print_place(win, event);
      if (!place || typeof keys !== "string" || !Number.isInteger(count) || !sidebar_page_keys(win).some((path) => path.join(" ") === keys)) return false;
      begin_start(win, { frame_win: place.frame_win, page: { print: true, doc: place.doc, keys, count } });
      return starting?.win === win;
    }

    // ---- The results of the address bar and the search bar.
    // The popup walk (desertfox-popup-walk.js) takes the binding and the page hint keys there in the state where it walks j and k, and calls `start_urlbar` or `start_urlbar_page`.
    // That is the one start with the focus in a field: typed before the user moved into the results, the keys are text.

    // Firefox's view (`div.urlbarView`) is a top-layer popover, no XUL panel, so its labels go in a layer inside it. Its keyboard-selectable elements, as Firefox's own selector reads them (the attribute checks are in `urlbar_targets`), and the one-off search buttons.
    const URLBAR_TAKE = "[role=button], [selectable], a, button.searchbar-engine-one-off-item";
    const URLBAR_ROW = "urlbarView-row";
    const ONE_OFF = "searchbar-engine-one-off-item";
    // Firefox sets `userSelectionBehavior` to "tab" or "arrow" when one of those keys moves the selection into the results, and back to "none" on each edit and each opening of the view.
    const MOVED_INTO_RESULTS = new Set(["tab", "arrow"]);
    // The quick actions (`data-action`) that click at once: each opens a page, a window, a dialog or a tool, or toggles the tab's sound. Any other action waits for Enter, among them restart, refresh (which resets the profile), clear (history) and update.
    const URLBAR_AT_ONCE_ACTIONS = new Set(["addons", "bookmarks", "colorpicker", "downloads", "editpdf", "extensions", "firefoxview", "help", "inspect", "library", "logins", "mute", "print", "private", "savepdf", "screenshot", "settings", "themes", "translate", "viewsource"]);
    // Such a row comes only from text the user typed or pasted. Its pick waits as a bookmarks tree row's does, so the address runs only on the user's own Enter.
    const URLBAR_WAIT_SCHEMES = /^(javascript|data):/i;

    const urlbar_row_of = (element) => closest_of(element, (at) => has_class(at, URLBAR_ROW));

    // The bar whose field has the focus, with its results open and the user moved into them, else undefined.
    function focused_results(win) {
      // No `ime_in_field` check: the address bar's own field enables the input method. The popup walk takes no key that composes.
      if (window_type(win) !== BROWSER) return undefined;
      const focused = core.focused_element(win);
      const bar = [win.gURLBar, win.document.getElementById("searchbar-new")].find((each) => each?.inputField != null && each.inputField === focused);
      return bar?.view?.isOpen === true && bar.view.panel && MOVED_INTO_RESULTS.has(bar.controller?.userSelectionBehavior) ? bar : undefined;
    }

    // What the keyboard can select in the view and the user sees at its box. A row's main part and each of its buttons get a label. The result menu button (`keyboard-inaccessible`) and a disabled element get none, and neither does an element outside a row that is no one-off, since a pick there finds no result.
    // Each target keeps the result its row showed at the collect: Firefox reuses rows in place as results stream in.
    function urlbar_targets(win, bar) {
      const view = bar.view.panel;
      const area = box_of(view);
      const found = [];
      for (const element of new Set(view.querySelectorAll(URLBAR_TAKE))) {
        if (element.hasAttribute("keyboard-inaccessible") || element.getAttribute("aria-disabled") === "true" || !usable(element)) continue;
        const row = urlbar_row_of(element);
        if (!row && !has_class(element, ONE_OFF)) continue;
        const box = box_of(element);
        if (big_enough(box) && within(box, area) && shows_at_its_box(win.document, element, box)) found.push({ element, box, place: "panel", silent: true, urlbar: { bar, result: row?.result } });
      }
      return found;
    }

    // The target still shows the result it was labelled for, in a view still open. A one-off has no row and no result.
    // A row whose result reads as nothing never matches, so a pick fails closed should a later Firefox hide the result from this realm.
    function urlbar_same({ element, urlbar }) {
      if (urlbar.bar.view?.isOpen !== true) return false;
      const row = urlbar_row_of(element);
      if (!row) return urlbar.result === undefined && has_class(element, ONE_OFF);
      return is_record(urlbar.result) && row.result === urlbar.result;
    }
    // The web address a row stands for, read at each call, only while the row still shows the result of its label.
    const urlbar_address = (target) => (urlbar_same(target) ? on_the_web(target.urlbar.result?.payload?.url) : undefined);

    // Ends `owner` on any change of the results, through the controller's own listeners: a new query, new or removed results, or the view closing.
    function watch_results(owner, bar, end) {
      const listener = { onQueryStarted: end, onQueryResults: end, onQueryResultRemoved: end, onViewClose: end };
      bar.controller.addListener(listener);
      owner.undo.push(() => bar.controller.removeListener(listener));
    }

    // Whether a pick in the results waits for Enter. A one-off enters search mode or opens the search settings, but adding an engine installs one from the page. A quick action waits unless the list names it, and a button that enters search mode does not.
    // A row's main part opens its result, unless its address is javascript: or data:. A row's buttons (tips such as restart to update, split buttons), its links and anything else wait.
    function urlbar_grants(element) {
      if (has_class(element, ONE_OFF)) return has_class(element, "searchbar-engine-one-off-add-engine");
      if (has_class(element, "urlbarView-action-btn")) return !(element.getAttribute("data-provides-searchmode") === "true" || URLBAR_AT_ONCE_ACTIONS.has(element.getAttribute("data-action")));
      const row = urlbar_row_of(element);
      if (!row || !element.hasAttribute("selectable") || !is_record(row.result?.payload)) return true;
      return URLBAR_WAIT_SCHEMES.test(String(row.result.payload.url ?? ""));
    }

    // The popup walk's starts. Each runs only with the binding or page hint key the state lists, a trusted key and the results the user moved into.
    function urlbar_place(win, event) {
      if (event?.isTrusted !== true || !core.may_act(win) || menu_open(win.document)) return undefined;
      return focused_results(win);
    }
    function start_urlbar({ window: win, event, keys }) {
      const bar = urlbar_place(win, event);
      if (!bar || typeof keys !== "string" || !core.chrome_hint_keys(win).some((binding) => binding.join(" ") === keys)) return false;
      begin_start(win, { urlbar: bar });
      return starting?.win === win;
    }
    function start_urlbar_page({ window: win, event, keys, count }) {
      const bar = urlbar_place(win, event);
      if (!bar || typeof keys !== "string" || !Number.isInteger(count) || !sidebar_page_keys(win).some((path) => path.join(" ") === keys)) return false;
      begin_start(win, { page: { urlbar: bar, keys, count } });
      return starting?.win === win;
    }

    // A page hint key in the results: the actions and filters of the sidebar. A link action labels only the rows with a web address.
    function urlbar_page_collect(asked, tag, action, colors, options) {
      end_start();
      if (!sidebar_pair(action, options.filter)) return { ok: false, error: "This hint does not run in the address bar" };
      const refused = asked_problem(asked);
      if (refused) return { ok: false, error: refused };
      const { win } = asked;
      const { urlbar } = asked.page;
      const takes = (target) => action === "follow" || urlbar_address(target) !== undefined;
      core.keep_picked_links(tag, []);
      // A follow filter labels every target, as in the sidebar. It is dropped, so a pick reads no rule meant for a page's wrapper boxes.
      const page = { urlbar, action, ...options, filter: action === "follow" ? undefined : options.filter };
      const read = () => urlbar_targets(win, urlbar).filter(takes);
      return open_session(tag, win, read(), colors, { urlbar, page, reread: read, early_keys: asked.early_keys, keyed: true });
    }

    function on_start_key(event) {
      if (!event.isTrusted || event.isComposing || MODIFIER_KEYS.has(event.key)) return;
      if (!core.may_act(starting.win)) return end_start();
      const typed = held_key(event, starting.win);
      if (typed === ENDS) return end_start();
      if (typed !== undefined && typed !== TAKEN && starting.early_keys.length < MAX_EARLY_KEYS) starting.early_keys.push(typed);
    }

    // The popup walk (desertfox-popup-walk.js) claims the places it walks, so its `gg` and a `hint.browser` binding that starts with `g` split no prefix between two listeners.
    // `claim` answers whether the walk owns the window's keys right now. There `on_free_key` takes none, and the walk starts hints through `start_place`.
    // Like the core's `share_*` slots, the first claim stays. A null claim gives the slot back.
    let place_claim = null;
    function claim_places(claim) {
      if (typeof claim !== "function") place_claim = null;
      else if (place_claim) core.log_once("two features claim the hint places, the first one stays");
      else place_claim = claim;
    }
    function walk_owns(win) {
      try {
        return place_claim?.(win) === true;
      } catch {
        return false;
      }
    }

    // The places `on_free_key` serves: the focus in a place this file labels, out of a field, with no menu open. The sidebar, the strip and the print dialog have listeners of their own.
    function free_place(win) {
      const place = chrome_place(win);
      return place && !place.sidebar && !place.strip && !place.print && !field_focused(win) && !menu_open(win.document) ? place : undefined;
    }
    // The start for a `hint.browser` binding the popup walk matched itself in such a place.
    function start_place({ window: win, event, keys }) {
      if (event?.isTrusted !== true || typeof keys !== "string" || !core.may_act(win)) return false;
      if (!core.chrome_hint_keys(win).some((binding) => binding.join(" ") === keys)) return false;
      const place = free_place(win);
      if (!place) return false;
      begin_start(win, { frame_win: place.frame_win });
      return starting?.win === win;
    }

    // A key in a window with no session or start of its own: one of a `hint.browser` binding, with the focus in a place this file labels and not in a field.
    function on_free_key(win, record, event) {
      if (!event.isTrusted || event.defaultPrevented || event.isComposing || event.keyCode === 229 || MODIFIER_KEYS.has(event.key)) return;
      const holder = core.keys_held_by(win);
      const bindings = core.chrome_hint_keys(win);
      // The menu test reads every menu of the window, so it goes last: most keys are typed in a page, which `chrome_place` turns away cheaply.
      const place = (holder === undefined || holder === PREFIX_OWNER) && bindings.length > 0 ? free_place(win) : undefined;
      const free = place && !walk_owns(win);
      const step = free ? match_binding(bindings, record.held, event) : { take: false, held: [] };
      record.held = step.held;
      if (step.held.length > 0) core.hold_keys(win, PREFIX_OWNER);
      else core.release_keys(win, PREFIX_OWNER);
      if (!step.take) return note_start_key(win, record, bindings, event);
      event.preventDefault();
      event.stopImmediatePropagation();
      if (step.done) begin_start(win, { frame_win: place.frame_win });
    }

    // When a whole binding last went on to the page, per window: the content script starts hints for it with a plain collect.
    // This is no token as a chrome-focus start makes: the start comes back from the content script, which never sees what the module made.
    const start_keys = new WeakMap();

    // A panel of the sidebar, a page there outside a web content process (an add-on's, a crashed one) or the vertical strip has the focus, so no content script hears the key. With a holder it is the one-shot walk's (`<A-o>`), whose hint binding the extension starts with a plain collect.
    function key_in_sidebar(win) {
      const focused = core.keys_held_by(win) === undefined ? core.focused_element(win) : undefined;
      // A web page in the sidebar, such as the AI chat, can run content scripts, so its keys count as a tab's page keys do.
      if (focused?.isRemoteBrowser === true && String(focused.remoteType ?? "").startsWith("web")) return false;
      return focused != null && (focused.ownerDocument === win.SidebarController?.browser?.contentDocument || in_vertical_strip(win, focused));
    }

    // `record.typed`: the window's last keys that went on to the page, as many as the longest binding. A key typed in a field empties it, since there it types text. So does one typed in the sidebar (`key_in_sidebar`).
    function note_start_key(win, record, bindings, event) {
      if (event.repeat) return;
      if (bindings.length === 0 || field_focused(win) || key_in_sidebar(win)) {
        record.typed = [];
        return;
      }
      const at = time_now(win);
      const longest = Math.max(...bindings.map((binding) => binding.length));
      const in_sequence = record.typed.at(-1) !== undefined && at - record.typed.at(-1).at <= BINDING_GAP_MS;
      record.typed = [...(in_sequence ? record.typed : []), { token: core.token_of(event), at }].slice(-longest);
      const ends_in = (binding) => binding.length <= record.typed.length && binding.every((key, index) => record.typed[record.typed.length - binding.length + index].token === key);
      if (bindings.some(ends_in)) start_keys.set(win, at);
    }

    // Spends the window's start key, once, while fresh.
    function take_start_key(win) {
      const typed_at = start_keys.get(win);
      start_keys.delete(win);
      return typed_at !== undefined && time_now(win) - typed_at <= START_KEY_MS;
    }

    function listen(owner, target, type, handler, capture = true) {
      target.addEventListener(type, handler, capture);
      owner.undo.push(() => target.removeEventListener(type, handler, capture));
    }

    // The labels sit in the window's own document. Capture also hears the resize of a DevTools document docked in another tab and the unload of an inner frame, which move none of them. A resize is aimed at a window and an unload at its document.
    function listen_for_own_window(owner, win, types, end) {
      for (const type of types) listen(owner, win, type, (event) => (event.target.document ?? event.target) === win.document && end());
    }

    // `frame_win`: the window of the dialog the targets are in, whose close ends the session.
    // `keyed`: a key of the user's began the session, so a pick may mark a control that grants.
    // `page`: the page of Firefox's own the targets are on, and the session's action there.
    // `urlbar`: the bar whose results the targets are in.
    // `reread`: collects the targets again, or gives undefined once their place is gone. On a page in a content process it is async, takes the read that shows and gives { found } or { problem, gone }. A session without it never reads again.
    function start_session(tag, win, found, theme, { panel, frame_win, page, urlbar, early_keys = [], keyed = false, reread } = {}) {
      // A start's and a confirm's ends release the same hold a session takes, so they end first.
      end_start();
      end_confirm();
      end_session(true);
      if (!core.hold_keys(win, KEY_OWNER)) throw new Error("another feature holds the window's keys");
      // `picker_keys`: the extension runs hint mode keys, so `/` opens text mode. `query` is the typed text of the last draw, undefined in label mode.
      session = { tag, win, targets: new Map(), layers: {}, undo: [], seq: 0, drawn_gen: 0, pending: undefined, early_keys, keyed, page, spelled_keys: Boolean(page) || Boolean(urlbar) || needs_typed_label(win, panel, frame_win) || found.some((target) => target.tree_row), picker_keys: core.hint_mode_keys(win) !== undefined, typed: "", text: undefined, typed_at: 0, counts_at: Infinity, labels: undefined, query: undefined, look: { theme, panel, frame_win, page, urlbar }, reread: core.hint_reload_wanted?.(win) && !never_reloads(win, panel, frame_win) ? reread : undefined, ...first_read(), shown: [] };
      const owner = session;
      session.undo.push(() => drop_reading(owner));
      session.undo.push(() => core.release_keys(win, KEY_OWNER));
      try {
        add_session_parts(win, found, theme, panel, frame_win, page, urlbar);
      } catch (error) {
        // A half-built session has no timer or listeners to end it, so it would swallow the window's letters until Escape.
        end_session(false);
        throw error;
      }
    }

    // Where a pick can grant, the label the user typed must name the target, so an extension cannot pick another control: a page of Firefox's own, a doorhanger, a grant panel, a grant dialog and a bookmarks tree row, whose Enter opens any bookmark, about: and javascript: ones too.
    // The address bar's results take the same rule in `start_session`, since a row opens any address of the user's history.
    const needs_typed_label = (win, panel, frame_win) => panel?.panel.id === DOORHANGER_ID || panel?.row.at_once !== undefined || (frame_win !== undefined && grant_dialog(frame_win.document)) || window_type(win) === FILE_HANDLER;

    function session_target(owner, target) {
      const kind = target.element ? kind_of(target.element) : target.tree_row ? "tree_row" : "remote";
      // A target in a content process brings the text its frame script read, which is foreign input here too.
      const text = owner.picker_keys && !target.silent ? (target.element ? text_of(target.element, kind === "field") : clean_text(target.text)) : undefined;
      return { ...target, kind, text };
    }

    // The targets of a grant surface never change under the user: its pick must be the label the user spelled. The print dialog, whose Print waits for Enter, and bookmark properties, where nothing waits, spell labels too and read again.
    const reads_again_in = (doc) => print_settings(doc) || dialog_url(doc) === BOOKMARK_PROPERTIES_URL;
    const never_reloads = (win, panel, frame_win) => panel?.row.user_start_only === true || (needs_typed_label(win, panel, frame_win) && !(frame_win && reads_again_in(frame_win.document)));

    function add_session_parts(win, found, theme, panel, frame_win, page, urlbar) {
      const doc = win.document;
      for (const target of found) session.targets.set(next_target_id++, session_target(session, target));
      const window_layer = make_layer(doc, theme, true, page_look(page) ? PAGE_HOST_CLASS : HOST_CLASS);
      doc.documentElement.append(window_layer.host);
      session.layers.window = window_layer;
      session.undo.push(() => window_layer.host.remove());
      const end_told = () => end_session(true);
      const panel_view = panel?.view ?? urlbar?.view.panel;
      if (panel_view) {
        const panel_layer = make_layer(doc, theme, false);
        panel_view.prepend(panel_layer.host);
        session.layers.panel = panel_layer;
        session.undo.push(() => panel_layer.host.remove());
      }
      if (panel) listen(session, panel.panel, "popuphidden", (event) => event.target === panel.panel && end_session(true), false);
      if (urlbar) watch_results(session, urlbar, end_told);
      if (frame_win) {
        // A page can close its prompt at any time, and a click in the dialog lands in its own document. Another tab shows none of the dialog the labels mark.
        listen(session, frame_win, "unload", end_told);
        listen(session, frame_win, "mousedown", end_told);
        listen(session, win, "TabSelect", end_told);
      }
      if (page) listen(session, win, "TabSelect", end_told);
      if (page?.doc) for (const type of ["mousedown", "pagehide"]) listen(session, page.doc.defaultView, type, end_told);
      // A click, a scroll or a load in a page of another process reaches chrome only as the route's word that the page went.
      if (page?.remote) {
        session.undo.push(page.remote.on_gone(end_told));
        session.undo.push(() => take_remote(page)?.clear());
      }
      listen(session, win, "mousedown", end_told);
      listen(session, win, "deactivate", end_told);
      listen_for_own_window(session, win, ["resize", "unload"], end_told);
      const timer = win.setTimeout(() => session?.drawn_gen === 0 && end_session(true), FIRST_DRAW_MS);
      session.undo.push(() => win.clearTimeout(timer));
    }

    // Parts of at most PART_BYTES, each a list of [id, left, top, width, height] in CSS pixels of the window.
    function target_parts(targets) {
      const parts = [[]];
      for (const [id, target] of targets) {
        const row = [id, Math.round(target.box.left), Math.round(target.box.top), Math.round(target.box.width), Math.round(target.box.height)];
        const last = parts.at(-1);
        if (last.length > 0 && json_bytes([...last, row]) > PART_BYTES) parts.push([row]);
        else last.push(row);
      }
      return parts;
    }

    // Parts of [id, text] within PART_BYTES, at most MAX_TEXT_PARTS of them. A text past them is dropped from its target too, so the pick check reads only the texts the extension ranks.
    function text_parts(targets) {
      const parts = [[]];
      for (const [id, target] of targets) {
        if (target.text === undefined) continue;
        const row = [id, target.text];
        const last = parts.at(-1);
        if (last.length === 0 || json_bytes([...last, row]) <= PART_BYTES) last.push(row);
        else if (parts.length < MAX_TEXT_PARTS) parts.push([row]);
        else target.text = undefined;
      }
      return parts[0].length === 0 ? [] : parts;
    }

    // The checks every start makes of its window, after the window itself. A start from the results of `urlbar` is the one with the focus in a field, and holds while those results still show.
    function start_problem(win, urlbar) {
      if (menu_open(win.document)) return "Close the menu first";
      if (urlbar) return focused_results(win) === urlbar ? undefined : "The results changed";
      if (field_focused(win)) return "Leave the field first";
      return undefined;
    }

    // A page's labels take no theme, so no color the extension sent sits over a page. A sidebar session has no page under its labels, so `f` there draws as `gB` does.
    const page_look = (page) => page !== undefined && page.sidebar !== true;

    function open_session(tag, win, found, colors, places) {
      if (found.length === 0 && !places.waits_for_late_read) return { ok: false, error: "Nothing to hint here" };
      // The labels sit over controls that change settings, so no sheet of the extension's may move or hide them. A page's labels take no colors from it either.
      start_session(tag, win, found.slice(0, MAX_TARGETS), page_look(places.page) ? "" : theme_text(colors), places);
      send_targets(session, session.targets);
      return { ok: true };
    }

    function send_targets({ tag, picker_keys }, targets, read) {
      const of_read = read === undefined ? {} : { read };
      const parts = target_parts(targets);
      // The targets that lead the order, such as a woken media player's controls, come first in the map. The extension gives them the shortest labels.
      const first = [...targets.values()].findIndex((target) => !target.lead);
      const leading = first === -1 ? targets.size : first;
      parts.forEach((rows, part) => send("chrome_hints.targets", { session: tag, part, parts: parts.length, targets: JSON.stringify(rows), ...of_read, ...(leading > 0 && { first: leading }) }));
      const found_texts = text_parts(targets);
      // A read with no texts says so, or the extension keeps the texts of the read before.
      const texts = read !== undefined && picker_keys && found_texts.length === 0 ? [[]] : found_texts;
      texts.forEach((rows, part) => send("chrome_hints.texts", { session: tag, part, parts: texts.length, texts: JSON.stringify(rows), ...of_read }));
    }

    const panel_place = ({ panel, row }) => {
      const { view, found } = panel_targets(panel, row);
      // The labels sit inside the view, so a panel that slid to another view has no place for them.
      const reread = () => {
        const now = panel.state === "open" ? panel_targets(panel, row) : undefined;
        return now?.view === view ? now.found : undefined;
      };
      return { found, places: { panel: { panel, view, row }, reread } };
    };

    // The targets of a place the focus is in, outside a panel, and the same read again while the focus is still in that place.
    const place_targets = (win, place) => (place.sidebar ? sidebar_targets(win, place.doc) : place.strip ? window_targets(win) : place.print ? print_targets(win, place.doc) : control_targets(win, place.doc));
    const reread_place = (win, place) => () => {
      const now = chrome_place(win);
      return now && !now.opened && now.doc === place.doc && now.strip === place.strip ? place_targets(win, now) : undefined;
    };

    function collect({ session: tag, window_id, colors }) {
      if (!enabled_by_pref()) return { ok: false, error: "The browser module is off" };
      const { win, problem } = window_for(window_id);
      if (!win) return { ok: false, error: problem };
      const refused = start_problem(win);
      if (refused) return { ok: false, error: refused };
      const opened = open_panels(win.document)[0];
      if (opened?.row.user_start_only) return { ok: false, error: "Type the hint key in the panel" };
      const { found: all_found, places } = opened ? panel_place(opened) : { found: window_targets(win), places: { reread: () => window_targets(win) } };
      let found = all_found;
      let keyed = found.some(({ element }) => grants(win, element));
      // A compromised extension could otherwise mark Allow with no key from the user, and the user's next lone Enter would grant.
      if (keyed && !take_start_key(win)) {
        if (opened) return { ok: false, error: "Type the hint key to label the prompt" };
        // The window's controls carry no grant of their own but a notification bar's, so the rest still get labels and the bar's waiting buttons stay bare.
        found = found.filter(({ element }) => !grants(win, element));
        keyed = false;
      }
      return open_session(tag, win, found, colors, { ...places, keyed });
    }

    // Why the start `asked` may not open a session now, or undefined.
    function asked_problem(asked) {
      if (!enabled_by_pref()) return "The browser module is off";
      if (Date.now() - asked.made_at > START_TOKEN_MS) return "The hint key is stale";
      const win = asked.win;
      if (win.closed) return "The window is gone";
      if (Services.focus.activeWindow !== win) return "The window is not in front";
      if (!core.may_act(win)) return "DesertFox cannot run in this window";
      return start_problem(win, asked.urlbar ?? asked.page?.urlbar);
    }

    // A start the user's key asked for in chrome. The token is spent here whatever the answer, so a second request with it finds nothing. A page's token opens nothing here.
    function collect_here({ session: tag, start, colors }) {
      const asked = starting;
      if (!asked || asked.token !== start) return { ok: false, error: "The hint key is stale" };
      end_start();
      if (asked.page) return { ok: false, error: "The hint key is stale" };
      const refused = asked_problem(asked);
      if (refused) return { ok: false, error: refused };
      const win = asked.win;
      if (asked.urlbar) return open_session(tag, win, urlbar_targets(win, asked.urlbar), colors, { urlbar: asked.urlbar, reread: () => urlbar_targets(win, asked.urlbar), early_keys: asked.early_keys, keyed: true });
      const place = chrome_place(win);
      if (!place) return { ok: false, error: "Nothing to hint here" };
      if (asked.print_doc && place.doc !== asked.print_doc) return { ok: false, error: "The print dialog changed" };
      if (place.opened) {
        const { found, places } = panel_place(place.opened);
        return open_session(tag, win, found, colors, { ...places, early_keys: asked.early_keys, keyed: true });
      }
      return open_session(tag, win, place_targets(win, place), colors, { frame_win: place.frame_win, reread: reread_place(win, place), early_keys: asked.early_keys, keyed: true });
    }

    // A start the user's hint key asked for on a page of Firefox's own. As with collect_here, the token is spent whatever the answer, and it opens only on the page it was typed on, still shown in its tab.
    // `filter` and `rapid` come from an extension that runs the `hb` feature. An older one sends neither, and its yank is copied here (see `run_link`).
    // `focus` needs a filter of its own list. `follow` takes the links and element filters, never images. An action of links takes `links` or `images` or none.
    function allowed_pair(action, filter) {
      if (action === ITEM_ACTION || filter === "lists") return action === ITEM_ACTION && filter === "lists";
      if (GRAB_ACTIONS.includes(action) || filter === "draggable" || filter === "drop") return (action === GRAB_ACTION && filter === "drop") || (GRAB_ACTIONS.includes(action) && GRAB_SOURCES.includes(filter));
      if (filter === "media") return action === "follow" || action === "yank" || action === MEDIA_MODE_ACTION;
      if (action === "focus") return FOCUS_FILTERS.includes(filter);
      if (action === "follow") return filter === undefined || FOLLOW_FILTERS.includes(filter);
      if (action === "hover") return HOVER_FILTERS.includes(filter);
      if (action === "double_click") return DOUBLE_CLICK_FILTERS.includes(filter);
      if (action === "download") return DOWNLOAD_FILTERS.includes(filter);
      if (action === CONTEXT_MENU_ACTION) return CONTEXT_MENU_FILTERS.includes(filter);
      if (TEXT_ACTIONS.includes(action)) return filter === "every";
      if (action === IMAGE_ACTION) return filter === "images";
      if (filter === "frames") return action === "yank" || action === INSPECT_ACTION;
      if (VISUAL_ACTIONS.includes(action)) return filter === "prose";
      return LINK_ACTIONS.includes(action) && (filter === undefined || filter === "links" || filter === "images");
    }
    function page_collect({ session: tag, start, action, colors, filter, rapid }) {
      const asked = starting;
      if (!asked || asked.token !== start || asked.collecting) return { ok: false, error: "The hint key is stale" };
      const options = { filter: PAGE_FILTERS.includes(filter) ? filter : undefined, rapid: rapid === 1 && RAPID_ACTIONS.includes(action) };
      if (asked.page?.sidebar) return sidebar_page_collect(asked, tag, action, colors, options);
      if (asked.page?.print) return print_page_collect(asked, tag, action, colors, options);
      if (asked.page?.urlbar) return urlbar_page_collect(asked, tag, action, colors, options);
      // A click on an image lands on the control around it, with no grant check on that control, so images never go with `follow`. Each other filter goes only with the action its list names.
      if (!allowed_pair(action, options.filter)) {
        end_start();
        return { ok: false, error: "This hint does not run on this page" };
      }
      // Caret and visual mode run only on a page of this process: a page in a content process has no mode here. Item mode runs on a restricted host too, through the item feature's own frame script.
      if (asked.page?.kind && (VISUAL_ACTIONS.includes(action) || (action === ITEM_ACTION && asked.page.kind !== "restricted"))) {
        end_start();
        return { ok: false, error: "This hint does not run on this page" };
      }
      if (asked.page?.kind && action === ITEM_ACTION) return content_list_collect(asked, tag, colors);
      // The target pass of a grab opens only on the start its source pick minted, and the source pass never on one.
      if ((action === GRAB_ACTION && options.filter === "drop") !== (asked.page?.grab !== undefined)) {
        end_start();
        return { ok: false, error: "The hint key is stale" };
      }
      if (asked.page?.kind) return content_page_collect(asked, tag, action, colors, options);
      end_start();
      if (!asked.page) return { ok: false, error: "The hint key is stale" };
      const refused = asked_problem(asked);
      if (refused) return { ok: false, error: refused };
      const { win } = asked;
      const { browser, inner, doc } = asked.page;
      const still_shown = () => tabs_of(win)?.selectedBrowser === browser && browser.innerWindowID === inner && page_document(browser) === doc;
      if (!still_shown()) return { ok: false, error: "The page changed" };
      core.keep_picked_links(tag, []);
      if (GRAB_ACTIONS.includes(action)) {
        // On a page of Firefox's own only a `moz-reorderable-list` reacts to a drag, so a source filter other than its handles has nothing to grab here.
        const found = options.filter === "draggable" || asked.page.grab !== undefined ? grab_targets(win, doc, asked.page.grab) : [];
        if (found.length === 0 && asked.page.grab === undefined) return { ok: false, error: GRAB_IGNORED };
        return open_session(tag, win, found, colors, { page: { doc, action, ...options, grab: asked.page.grab }, early_keys: asked.early_keys, keyed: true });
      }
      // An item list session picks a list by its one label, and a lone list with none, so it never reads again.
      const reread = action === ITEM_ACTION ? undefined : () => (still_shown() ? page_targets(win, doc, action, options.filter) : undefined);
      return open_session(tag, win, page_targets(win, doc, action, options.filter), colors, { page: { doc, action, ...options }, reread, early_keys: asked.early_keys, keyed: true });
    }

    // A row is the one control there, so the follow filters that name controls all label every row, and a link action labels only the rows with a web address. Images, fields, a hover, a focus, a double click, a download and a text copy have nothing to run on in the sidebar.
    const SIDEBAR_FOLLOW_FILTERS = [undefined, "links", "buttons", "every", "prose"];
    const sidebar_pair = (action, filter) => (action === "follow" ? SIDEBAR_FOLLOW_FILTERS.includes(filter) : LINK_ACTIONS.includes(action) && (filter === undefined || filter === "links"));

    // The same start in a sidebar panel or the vertical strip. It opens only where the key was typed: the same panel document, or the strip, with the focus still there.
    function sidebar_page_collect(asked, tag, action, colors, options) {
      end_start();
      if (!sidebar_pair(action, options.filter)) return { ok: false, error: "This hint does not run in the sidebar" };
      const refused = asked_problem(asked);
      if (refused) return { ok: false, error: refused };
      const { win } = asked;
      const { doc } = asked.page;
      const place = chrome_place(win);
      if (!(doc === undefined ? place?.strip : place?.sidebar && place.doc === doc)) return { ok: false, error: "The sidebar changed" };
      const takes = (target) => action === "follow" || row_address(target) !== undefined;
      const reread = reread_place(win, place);
      core.keep_picked_links(tag, []);
      return open_session(tag, win, place_targets(win, place).filter(takes), colors, { page: { sidebar: true, doc, action, ...options }, reread: () => reread()?.filter(takes), early_keys: asked.early_keys, keyed: true });
    }

    // The same start in the print dialog: only `follow` with no filter, so F, a yank or a hover do nothing there. The session is the one `gB` opens, keyed, with its grant waits: Print waits for the user's Enter.
    function print_page_collect(asked, tag, action, colors, options) {
      end_start();
      if (action !== "follow" || options.filter !== undefined) return { ok: false, error: "This hint does not run in the print dialog" };
      const refused = asked_problem(asked);
      if (refused) return { ok: false, error: refused };
      const { win } = asked;
      const place = chrome_place(win);
      if (!place?.print || place.doc !== asked.page.doc) return { ok: false, error: "The print dialog changed" };
      return open_session(tag, win, print_targets(win, place.doc), colors, { frame_win: place.frame_win, reread: reread_place(win, place), early_keys: asked.early_keys, keyed: true });
    }

    // The same start on a page in a content process. The start keeps the window's keys while the page answers, so a key typed meanwhile reaches neither the page nor another feature. Its token is spent at once.
    async function content_page_collect(asked, tag, action, colors, options) {
      asked.collecting = true;
      const { win } = asked;
      const { browser, inner, kind } = asked.page;
      const changed = () => (tabs_of(win)?.selectedBrowser !== browser || browser.innerWindowID !== inner || content_kind(browser) !== kind ? "The page changed" : undefined);
      const refused = asked_problem(asked) ?? changed();
      if (refused) {
        end_start();
        return { ok: false, error: refused };
      }
      const collected = await core.content_pages().collect(win, browser, action, options);
      // A click, a tab switch or the token's time ended the start meanwhile.
      const still_asked = starting === asked;
      if (still_asked) end_start();
      const problem = still_asked ? (collected.error ?? asked_problem(asked) ?? changed()) : "The hint key is stale";
      if (problem) {
        collected.remote?.clear();
        return { ok: false, error: problem };
      }
      try {
        core.keep_picked_links(tag, []);
        // A grab sends no text of the page, so its targets take none for text mode.
        const targets = GRAB_ACTIONS.includes(action) ? collected.targets.map((target) => ({ ...target, silent: true })) : collected.targets;
        const reread = async (shows) => {
          const again = changed() ? undefined : await collected.remote.collect_again(win, shows);
          const problem = changed();
          if (problem) return { problem, gone: true };
          return again.error === undefined ? { found: again.targets } : { problem: again.error, gone: again.unanswered !== true };
        };
        // A woken start with no target waits for the late read, which needs the second read. Without it the start says there is nothing, as before.
        const waits_for_late_read = collected.woken && targets.length === 0 && !GRAB_ACTIONS.includes(action) && core.hint_reload_wanted?.(win) === true;
        const opened = open_session(tag, win, targets, colors, { waits_for_late_read, page: { action, browser, inner, remote: collected.remote, ...options }, ...(!GRAB_ACTIONS.includes(action) && { reread }), early_keys: asked.early_keys, keyed: true });
        // A woken player mounts its controls a moment after the first read, so that start reads once more. A start that did not wake one reads no more than before.
        if (opened.ok && collected.woken) void read_late(session);
        // A start with nothing to label leaves no session to clear the frame script's, which holds the wake.
        else if (!opened.ok) collected.remote.clear();
        return opened;
      } catch (error) {
        collected.remote.clear();
        throw error;
      }
    }

    // The same start for `I` on a restricted host: the item feature's frame script finds the lists and keeps them, and the targets carry its ids and the boxes it mapped. A pick starts item mode on one, and the session clicks nothing.
    async function content_list_collect(asked, tag, colors) {
      asked.collecting = true;
      const { win } = asked;
      const { browser, inner, kind } = asked.page;
      const changed = () => (tabs_of(win)?.selectedBrowser !== browser || browser.innerWindowID !== inner || content_kind(browser) !== kind ? "The page changed" : undefined);
      const lister = core.item_lists?.()?.content_lists;
      const refused = asked_problem(asked) ?? changed() ?? (typeof lister === "function" ? undefined : "This hint does not run on this page");
      if (refused) {
        end_start();
        return { ok: false, error: refused };
      }
      const collected = await lister(win, browser);
      const still_asked = starting === asked;
      if (still_asked) end_start();
      const problem = still_asked ? (collected.error ?? asked_problem(asked) ?? changed()) : "The hint key is stale";
      if (problem) return { ok: false, error: problem };
      core.keep_picked_links(tag, []);
      return open_session(tag, win, collected.targets.map((target) => ({ ...target, silent: true })), colors, { page: { action: ITEM_ACTION, browser, inner, filter: "lists" }, early_keys: asked.early_keys, keyed: true });
    }

    // ---- Reading the targets again: `r` in the session (`chrome_hints.reload`) and the late read after a rapid pick.
    // A session that reads again, of this file or of the DevTools hints, holds the fields of `first_read` besides `tag`, `win`, `targets` and `picker_keys`. Its `reread` is undefined where `r` reads nothing.
    // A read is numbered. Its targets wait in `reading` until a whole draw names the read, so labels and targets change together and a pick before that draw finds the targets it was drawn for.
    // A key drops the read that waits: the user typed it at the old labels. The key says which read shows (`read`), so the extension goes back to those labels too.

    // One reload per this long in a session. A page that changes all the time cannot make a held key read it without end.
    const RELOAD_GAP_MS = 250;
    // As the late read of a page's hints: what a pick brings up after a short delay gets a label.
    const LATE_READ_MS = 250;

    const first_read = () => ({ read: 0, last_read: 0, reading: undefined, reloaded_at: -Infinity, reload_keys: [], spelling: "", all_labels: [] });

    // What names a target across reads: its element, or for a tree row its node, whose index moves, or the id the frame script keeps for an element of its page.
    const target_key = (target) => target.element ?? target.tree_row?.identity ?? target.remote_id;

    // Targets by id. A target the session already holds keeps its id. Two tree rows can show one address, so a key can hold several ids.
    function targets_by_id(owner, targets) {
      const known = new Map();
      for (const [id, target] of owner.targets) known.set(target_key(target), [...(known.get(target_key(target)) ?? []), id]);
      return new Map(targets.map((target) => [known.get(target_key(target))?.shift() ?? next_target_id++, target]));
    }
    const targets_of_read = (owner, found) => targets_by_id(owner, found.map((target) => session_target(owner, target)));

    function window_problem({ win, look }) {
      if (!enabled_by_pref() || !core.may_act(win) || Services.focus.activeWindow !== win) return "DesertFox cannot run in this window";
      return start_problem(win, look.urlbar);
    }

    // Reads the session's place again as its start did: { found }, or { problem }. `gone` says the place itself is no longer there. Undefined when a key, a newer read or the session's end dropped the read while a page in a content process answered.
    async function found_again(owner) {
      const problem = window_problem(owner);
      if (problem) return { problem };
      if (owner.page?.remote) return found_in_page(owner);
      const found = owner.reread();
      if (found === undefined) return { problem: "The place the hints labelled is gone", gone: true };
      // A start with no key of the user's labels no control that grants (`collect`), and so does its reload.
      return { found: (owner.keyed ? found : found.filter(({ element }) => !element || !grants(owner.win, element))).slice(0, MAX_TARGETS) };
    }

    async function found_in_page(owner) {
      // A start that waited with no target holds none, so its first read names no earlier read.
      const shows = owner.targets.values().next().value?.remote_read;
      const read = await until_dropped(owner, (done, failed) => void owner.reread(shows).then(done, failed));
      if (read === undefined || read.gone) return read;
      // The window can have changed while the page answered.
      const problem = window_problem(owner);
      return problem ? { problem } : read;
    }

    function send_read(owner, read, targets, renames) {
      owner.last_read = read;
      owner.reading = { read, targets, renames, sent_at: time_now(owner.win) };
      send_targets(owner, targets, read);
    }

    function drop_reading(owner) {
      owner.reading = undefined;
      owner.win.clearTimeout(owner.read_timer);
      owner.read_dropped?.();
      owner.read_timer = undefined;
      owner.read_dropped = undefined;
    }

    // What `begin` hands to its `done`, or undefined once a key, a newer read or the session's end drops it first.
    function until_dropped(owner, begin) {
      drop_reading(owner);
      return new Promise((resolve, reject) => {
        owner.read_dropped = () => resolve(undefined);
        begin(resolve, reject);
      });
    }
    const wait_to_read = (owner, ms) => until_dropped(owner, (done) => (owner.read_timer = owner.win.setTimeout(() => done(true), ms)));

    // Each `r` of the user's allows one reload, and only soon after it. The module follows the typed label itself (`spelling`), so an `r` in a label or in text is no such key, whatever the extension draws. Any other key takes back the ones before it.
    const RELOAD_KEY_MS = 2000;
    // The same for the draw of a read: later than this the user may be typing a label that showed.
    const READ_DRAW_MS = 2000;
    function note_reload_key(owner, token) {
      const { spelling } = owner;
      if (token === "/" && owner.picker_keys && has_texts(owner)) owner.spelling = "/";
      else if (token === "<Backspace>") owner.spelling = spelling.slice(0, -1);
      else if (is_char_token(token ?? "") && owner.all_labels.some((label) => label.startsWith(spelling + token.toLowerCase()))) owner.spelling += token.toLowerCase();
      const free = token?.toLowerCase() === "r" && owner.spelling === "" && owner.text === undefined && owner.query === undefined;
      owner.reload_keys = free ? [...owner.reload_keys, time_now(owner.win)] : [];
      // A whole label picks, so the next key starts another.
      if (owner.all_labels.includes(owner.spelling)) owner.spelling = "";
    }
    function spend_reload_key(owner) {
      owner.reload_keys = owner.reload_keys.filter((typed_at) => time_now(owner.win) - typed_at <= RELOAD_KEY_MS);
      return owner.reload_keys.shift() !== undefined;
    }

    const READ_NONE = { ok: true, value: "none" };

    const reload = (args) => reload_session(session, args, { found_again, targets_of_read, runs: (owner) => session === owner, end: () => end_session(true) });

    // `surface.found_again(owner)` collects again as the start did, with the results of `found_again` above. `surface.targets_of_read(owner, found)` makes its targets by id, `surface.runs(owner)` says whether the session still runs, and `surface.end()` ends the session and tells the extension.
    async function reload_session(owner, { session: tag, read }, surface) {
      if (owner?.tag !== tag || !owner.reread || read <= owner.last_read || !spend_reload_key(owner)) return READ_NONE;
      drop_reading(owner);
      const wait = owner.reloaded_at + RELOAD_GAP_MS - time_now(owner.win);
      if (wait > 0 && !(await wait_to_read(owner, wait))) return READ_NONE;
      owner.reloaded_at = time_now(owner.win);
      const again = await surface.found_again(owner);
      // The session can end during the wait, also by a message of the same batch as the reload.
      if (!again || !surface.runs(owner)) return READ_NONE;
      const { found, problem, gone } = again;
      if (problem && !gone) return { ok: false, error: problem };
      if (problem || found.length === 0) {
        surface.end();
        return { ok: false, error: problem ?? "Nothing to hint here" };
      }
      send_read(owner, read, surface.targets_of_read(owner, found), true);
      return { ok: true, value: "sent" };
    }

    // The labels stay up meanwhile, and they stay as they are when the read finds the same targets (for a page in a content process, at the same places, since only a read moves its labels), finds none or cannot run now.
    async function read_late(owner) {
      if (!owner.reread || owner.page.sidebar || !(owner.page.doc || owner.page.remote)) return;
      // A start that waited with no target has nothing on screen, so a read that a key or a failure dropped ends it as an empty read does.
      const end_if_waiting_empty = () => {
        if (session !== owner || owner.targets.size > 0) return;
        owner.ended_empty = true;
        end_session(true);
      };
      const waited = await wait_to_read(owner, LATE_READ_MS);
      if (!waited || session !== owner) return end_if_waiting_empty();
      try {
        const again = await found_again(owner);
        if (!again) return end_if_waiting_empty();
        const { found = [], gone } = again;
        // Each later pick there would be refused.
        if (gone) return end_session(true);
        // A start that waited with no target ends when the late read finds none either, and the extension says so.
        if (found.length === 0 && owner.targets.size === 0) {
          owner.ended_empty = true;
          return end_session(true);
        }
        const targets = targets_of_read(owner, found);
        const same = targets.size === owner.targets.size && [...targets].every(([id, { box }]) => owner.targets.has(id) && !(owner.page.remote && box_moved(owner.targets.get(id).box, box)));
        if (found.length > 0 && !same) send_read(owner, owner.last_read + 1, targets, false);
      } catch (error) {
        core.log_once(`a late read of the hints failed: ${error}`);
        end_if_waiting_empty();
      }
    }

    // ---- Draw.

    // A label row from the extension: an id of the session's `targets` and a short label of hint letters. Anything else drops the whole part.
    function label_rows(text, targets) {
      const rows = parse_json(text);
      if (!Array.isArray(rows) || rows.length > targets.size) return undefined;
      for (const row of rows) {
        if (!Array.isArray(row) || row.length !== 2 || !targets.has(row[0]) || typeof row[1] !== "string" || [...row[1]].length > MAX_LABEL_CHARS || !LABEL.test(row[1])) return undefined;
      }
      return rows;
    }

    function label_node(doc, text, typed_length) {
      const node = doc.createElementNS(HTML, "div");
      node.className = "desertfox-hint";
      const typed = doc.createElementNS(HTML, "b");
      typed.textContent = text.slice(0, typed_length);
      const rest = doc.createElementNS(HTML, "span");
      rest.textContent = text.slice(typed_length);
      node.append(typed, rest);
      return node;
    }

    // A label's look, inline in a layer with no sheet, after the hint view's own (src/content/hints/view.ts). The colors are the checked theme's custom properties, with the hint view's defaults.
    const LABEL_STYLE = "position: fixed; padding: 2px 4px; border-radius: 3px; text-transform: uppercase; background: var(--desertfox-primary, #7fa3c9); color: var(--desertfox-bg-core, #0c0e13); border: 1px solid var(--desertfox-primary, #7fa3c9); box-shadow: 0 1px 3px #0008; font: bold 12px/1 monospace; white-space: nowrap;";
    // A page's labels take no theme at all, so their colors are fixed values.
    const PAGE_LABEL_STYLE = "position: fixed; padding: 2px 4px; border-radius: 3px; text-transform: uppercase; background: #7fa3c9; color: #0c0e13; border: 1px solid #7fa3c9; box-shadow: 0 1px 3px #0008; font: bold 12px/1 monospace; white-space: nowrap;";
    const LABEL_TYPED_STYLE = "opacity: .6; font-weight: inherit;";
    // The active match of text mode swaps the label's two colors, as on a page.
    const ACTIVE_STYLE = "background: var(--desertfox-bg-core, #0c0e13); color: var(--desertfox-primary, #7fa3c9);";
    const PAGE_ACTIVE_STYLE = "background: #0c0e13; color: #7fa3c9;";
    // The typed text of text mode and the hint key line, after the hint view's `.desertfox-hint-text` and `.desertfox-hint-keys`. Both go first in the layer, so labels paint over them.
    const QUERY_STYLE = "position: fixed; left: 50%; bottom: 48px; transform: translateX(-50%); padding: 4px 10px; border-radius: 3px; white-space: pre; background: var(--desertfox-primary, #7fa3c9); color: var(--desertfox-bg-core, #0c0e13); font: bold 12px/1 monospace;";
    const PAGE_QUERY_STYLE = "position: fixed; left: 50%; bottom: 48px; transform: translateX(-50%); padding: 4px 10px; border-radius: 3px; white-space: pre; background: #7fa3c9; color: #0c0e13; font: bold 12px/1 monospace;";
    // The key line sits at the right end of the window, so it clears the module's status bar by the height the bar publishes on the window.
    const KEY_LINE_STYLE = "position: fixed; right: 16px; bottom: calc(8px + var(--desertfox-statusbar-height, 0px)); padding: 4px 8px; white-space: pre; background: var(--desertfox-bg-core, #0c0e13); color: var(--desertfox-fg-core, #f5f5dc); font: 14px system-ui, sans-serif; border-radius: 6px;";
    const PAGE_KEY_LINE_STYLE = "position: fixed; right: 16px; bottom: calc(8px + var(--desertfox-statusbar-height, 0px)); padding: 4px 8px; white-space: pre; background: #0c0e13; color: #f5f5dc; font: 14px system-ui, sans-serif; border-radius: 6px;";
    // The hint view's fixed words (`label_key_line` and KEY_LINE_TEXT in src/content/hints/view.ts). A draw says `rapid` (0 or 1) only for a session where Space turns rapid on or off, and only then do the Space words show.
    const key_line_labels = (rapid, reload) => ["/: type text", ...(rapid === undefined ? [] : [rapid === 1 ? "Space: stop rapid" : "Space: rapid"]), "Tab: turn labels", ...(reload ? ["r: reload"] : [])].join(" \u00b7 ");
    const KEY_LINE_TEXT = "Enter: pick \u00b7 Tab: next \u00b7 Backspace: labels";
    // The same look as class rules, for the DevTools layers, whose labels the draw makes in many documents. DevTools adopts them in a constructed sheet, since the toolbox ignores an inline <style>. A fixed string of this file.
    const label_rules = `.desertfox-hint { ${LABEL_STYLE} } .desertfox-hint b { ${LABEL_TYPED_STYLE} }`;

    // A box of fixed text with its look inline, all as text: the extension's words never become markup.
    function text_node(doc, class_name, style, text) {
      const node = doc.createElementNS(HTML, "div");
      node.className = class_name;
      node.style.cssText = style;
      node.textContent = text;
      return node;
    }

    // The key line and the typed text of text mode, as nodes for the window layer. Both go first in a layer, so labels paint over them.
    function status_nodes(doc, page, { query, key_line, rapid, reload }) {
      const nodes = [];
      if (key_line) nodes.push(text_node(doc, "desertfox-hint-keys", page ? PAGE_KEY_LINE_STYLE : KEY_LINE_STYLE, query === undefined ? key_line_labels(rapid, reload) : KEY_LINE_TEXT));
      if (query !== undefined) nodes.push(text_node(doc, "desertfox-hint-text", page ? PAGE_QUERY_STYLE : QUERY_STYLE, `text: ${query}`));
      return nodes;
    }

    // Replaces every label with the rows of one complete draw. Each box is read now, so a label sits where its target is at this draw, and a pick checks against that.
    // `query` and `active` are the typed text and the active match of text mode, and `key_line` whether the key line shows.
    function apply_draw(rows, typed_length, { query, active, key_line, rapid, reload }) {
      const doc = session.win.document;
      const page = page_look(session.page);
      const by_place = { window: status_nodes(doc, page, { query, key_line, rapid, reload: reload === 1 && session.reread !== undefined }), panel: [] };
      const origin = session.layers.panel?.host.getBoundingClientRect();
      for (const [id, text] of rows) {
        const target = session.targets.get(id);
        // A target in a content process has the box the route mapped, at its collect.
        // A tree row that scrolled out of view or now names another node has no place to draw, so it gets no label and no pick.
        target.drawn = target.element ? window_box(session.win, target.element) : target.tree_row ? tree_row_now(session.win, target.tree_row) : target.box;
        if (!target.drawn) continue;
        const node = label_node(doc, text, typed_length);
        node.style.cssText = (page ? PAGE_LABEL_STYLE : LABEL_STYLE) + (id === active ? (page ? PAGE_ACTIVE_STYLE : ACTIVE_STYLE) : "");
        node.children[0].style.cssText = LABEL_TYPED_STYLE;
        if (target.place === "panel") {
          node.style.position = "absolute";
          node.style.left = `${Math.round(target.drawn.left - origin.left)}px`;
          node.style.top = `${Math.round(target.drawn.top - origin.top)}px`;
        } else {
          node.style.left = `${Math.max(0, Math.round(target.drawn.left))}px`;
          node.style.top = `${Math.max(0, Math.round(target.drawn.top))}px`;
        }
        by_place[target.place].push(node);
      }
      session.layers.window.box.replaceChildren(...by_place.window);
      session.layers.panel?.box.replaceChildren(...by_place.panel);
    }

    // Turns the stacking order of each set of overlapping labels by one, as the hint view's `rotate_overlaps_`: the top label goes to the bottom, or with `back` the bottom one comes to the top. The boxes are read now, so a label that moved counts where it is.
    function rotate_labels(layers, back) {
      for (const layer of layers) {
        if (!layer) continue;
        const order = [...layer.box.children];
        const labels = order.filter((node) => node.className === "desertfox-hint");
        const boxes = labels.map((node) => node.getBoundingClientRect());
        for (const group of overlap_groups(boxes)) {
          const stack = group.map((index) => labels[index]);
          const moved = back ? stack[0] : stack.at(-1);
          order.splice(order.indexOf(moved), 1);
          order.splice(back ? order.indexOf(stack.at(-1)) + 1 : order.indexOf(stack[0]), 0, moved);
        }
        layer.box.replaceChildren(...order);
      }
    }

    // The sets of two or more boxes that overlap, each in drawing order. Overlap is transitive: a box that overlaps any box of a set joins it.
    function overlap_groups(boxes) {
      const overlaps = (a, b) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
      const groups = [];
      boxes.forEach((box, index) => {
        const joined = groups.filter((group) => group.some((other) => overlaps(boxes[other], box)));
        const merged = [...joined.flat(), index].sort((a, b) => a - b);
        for (const group of joined) groups.splice(groups.indexOf(group), 1);
        groups.push(merged);
      });
      return groups.filter((group) => group.length > 1);
    }

    // A draw comes in parts, and only a whole draw shows: a part that never comes leaves the labels before it, and the next draw replaces them. A part of an older draw is dropped.
    // `owner` is a session with `targets`, `drawn_gen` and `pending`. Returns the rows of a whole draw once its last part is in, else undefined.
    // Text mode's `query` is short text with no control or format character and `active` an id of the session, and every part of a draw carries the same.
    // `targets`: the ids a draw may name, when not those that show. `read` names the read they come from, and every part of a draw carries the same.
    function whole_draw(owner, { gen, part, parts, typed, labels, query, active, key_line, rapid, read, reload }, targets = owner.targets) {
      if (!Number.isInteger(gen) || gen <= owner.drawn_gen || !Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS || !Number.isInteger(part) || part < 0 || part >= parts) return undefined;
      if (typeof typed !== "string" || [...typed].length > MAX_LABEL_CHARS) return undefined;
      if (query !== undefined && (typeof query !== "string" || [...query].length > MAX_TEXT_CHARS || /[\p{Cc}\p{Cf}]/u.test(query))) return undefined;
      if ((active !== undefined && !targets.has(active)) || (reload !== undefined && reload !== 1) || (key_line !== undefined && key_line !== 1) || (rapid !== undefined && rapid !== 0 && rapid !== 1)) return undefined;
      const rows = label_rows(labels, targets);
      if (!rows) return undefined;
      if (owner.pending?.gen !== gen) {
        if (owner.pending && owner.pending.gen > gen) return undefined;
        owner.pending = { gen, parts, typed, query, active, key_line, rapid, read, reload, got: new Map() };
      }
      const pending = owner.pending;
      if (pending.parts !== parts || pending.typed !== typed || pending.query !== query || pending.active !== active || pending.key_line !== key_line || pending.rapid !== rapid || pending.read !== read || pending.reload !== reload) return undefined;
      pending.got.set(part, rows);
      if (pending.got.size < parts) return undefined;
      owner.pending = undefined;
      return [...pending.got.keys()].sort((a, b) => a - b).flatMap((index) => pending.got.get(index));
    }

    // Whether a draw swaps in the read that waits. Undefined for a draw of neither that read nor the one that shows.
    function draw_swaps({ win, reading, read: shows }, { read = 0 }) {
      if (reading !== undefined && read === reading.read && time_now(win) - reading.sent_at <= READ_DRAW_MS) return true;
      return read === shows ? false : undefined;
    }

    function draw(args) {
      if (!session || session.tag !== args.session) return { ok: true };
      const { reading } = session;
      const swaps = draw_swaps(session, args);
      if (swaps === undefined) return { ok: true };
      const rows_drawn = whole_draw(session, args, swaps ? reading.targets : session.targets);
      if (!rows_drawn) return { ok: true };
      // The extension never narrows to nothing, so a draw with no labels would only hold the keys with nothing shown.
      if (rows_drawn.length === 0) {
        end_session(true);
        return { ok: true };
      }
      if (session.spelled_keys && !(swaps ? (reading.renames || gives_away_none(session, rows_drawn)) && is_prefix_free(rows_drawn) : keeps_labels(session, rows_drawn))) return { ok: true };
      const first = session.drawn_gen === 0;
      if (swaps) show_read(session, reading);
      if (first || swaps) {
        session.all_labels = rows_drawn.map(([, label]) => label);
        session.shown = [...new Set([...(first || reading.renames ? [] : session.shown), ...session.all_labels])];
      }
      if ((first || swaps) && session.spelled_keys) {
        session.labels = new Map(rows_drawn);
        // After a late read every label the user saw still names its target, so the keys count on.
        if (first || reading.renames) session.counts_at = time_now(session.win) + LABELS_SEEN_MS;
      }
      session.drawn_gen = args.gen;
      session.query = args.query;
      session.active = args.active;
      apply_draw(rows_drawn, [...args.typed].length, args);
      if (first) for (const key of session.early_keys.splice(0)) push_key(key);
      return { ok: true };
    }

    function show_read(owner, { read, targets }) {
      owner.targets = targets;
      owner.read = read;
      owner.reading = undefined;
      owner.typed = "";
      owner.text = undefined;
      owner.spelling = "";
    }

    // No label is spelled on the way to a longer one.
    const is_prefix_free = (rows) => rows.every(([, label], index) => rows.every(([, other], at) => at === index || !other.startsWith(label)));
    // A late read comes with no key of the user's, so no label that showed may name another target now, and none may end early on a label that starts it (`shown`, every label since the user's last `r`).
    function gives_away_none(owner, rows) {
      // A start that waited with no target has drawn no label yet.
      const id_of = new Map([...(owner.labels ?? [])].map(([id, label]) => [label, id]));
      return rows.every(([id, label]) => (!id_of.has(label) || id_of.get(label) === id) && !owner.shown.some((shown) => shown !== label && shown.startsWith(label)));
    }

    // A page session's labels are those of its first draw, or of the last read's: none the start of another, and a later draw only shows fewer of them. So the keys typed name one target, and no label is spelled on the way to a longer one.
    function keeps_labels(owner, rows) {
      if (owner.labels === undefined) return is_prefix_free(rows);
      return rows.every(([id, label]) => owner.labels.get(id) === label);
    }

    // ---- Grants: the fixed table of the controls whose pick waits for Enter.

    // The doorhangers whose second button denies once: Firefox's permission prompts, where it reads Block, Don't allow or Not now. Another doorhanger's second button waits for Enter, as an unknown control does.
    // A deny that stays waits too, since it takes away what the user may want later. Notifications' second button is Always Block, so it is not here.
    const DENYING_PROMPTS = new Set(["geolocation", "xr", "persistent-storage", "midi", "storage-access", "local-network", "loopback-network", "webRTC-shareDevices"]);
    // The tab prompt types that send a login to the site.
    const LOGIN_PROMPTS = new Set(["prompt:promptUserAndPass", "prompt:promptPassword"]);
    // Page Info's permission radios are `<permission>#<state>`. These states deny: Block (2) and Always Ask (3).
    const DENYING_STATE = /#[23]$/;
    // A download row's button by its icon: cancel (also delete a blocked file), retry, and the arrow to the blocked-download view. Show in folder is a fourth, but a blocked row's button with that icon asks to open or allow the file.
    const AT_ONCE_DOWNLOAD_ICONS = ["downloadIconCancel", "downloadIconRetry", "downloadIconSubviewArrow"];
    const SECURITY_DELAY_PREF = "security.notification_enable_delay";

    const has_class = (element, name) => element.classList?.contains(name) ?? false;
    // The nearest of `element` and its ancestors, through shadow roots, that passes `test`.
    function closest_of(element, test) {
      for (let at = element; at; at = at.parentNode ?? at.host) if (test(at)) return at;
      return null;
    }
    const prompt_of = (element) => closest_of(element, (at) => at.localName === "popupnotification");
    const bar_of = (element) => closest_of(element, (at) => at.localName === "notification-message");
    const notification_of = (prompt) => prompt.notification ?? prompt.wrappedJSObject?.notification;

    // Whether a pick of `element` grants something, so it waits for Enter. On a surface that can grant (a doorhanger, a notification bar, the downloads lists, the site, permission, bookmark and tab group panels, Page Info's permissions, the two grant dialogs and the two permission list dialogs), a control the table does not name grants.
    function grants(win, element) {
      if (page_row(element.ownerDocument)?.grants?.(element)) return true;
      if (closest_of(element, (at) => has_class(at, "urlbarView"))) return urlbar_grants(element);
      const grant_panel = PANELS.find((row) => row.at_once && holds(panel_of(element.ownerDocument, row), element));
      if (grant_panel) return !grant_panel.at_once(element);
      const prompt = prompt_of(element);
      if (prompt) return prompt_grants(prompt, element);
      const bar = bar_of(element);
      if (bar) return bar_grants(bar, element);
      if (closest_of(element, (at) => at.id === "downloadsListBox" || at.id === "downloadsPanel")) return download_grants(win, element);
      if (closest_of(element, (at) => at.id === "permList")) return !(element.localName === "radio" && DENYING_STATE.test(element.id));
      const url = dialog_url(element.ownerDocument);
      const button_type = element.getAttribute("dlgtype");
      // A drop-down only opens: the user then chooses in it with the keys.
      if (url === EXTERNAL_PROTOCOL_URL || url === CLIENT_CERT_URL) return !(button_type === "cancel" || element.localName === "menulist");
      // Removing a Block entry there lets the site do more, and Save Changes applies it. So only adding a block, Cancel and a drop-down click at once.
      if (PERMISSION_LIST_URLS.has(url)) return !(element.id === "btnBlock" || button_type === "cancel" || element.localName === "menulist");
      if (DIALOG_WAITS.has(url)) return DIALOG_WAITS.get(url)(element);
      // A tab prompt's checkbox either stops the site's prompts or, on a prompt from a background tab, lets the site take the focus to its tab. Both read alike in the DOM, so each waits.
      if (url === PROMPT_URL) return (button_type === "accept" && LOGIN_PROMPTS.has(prompt_kind(element.ownerDocument))) || element.id === "checkbox";
      return false;
    }

    function prompt_grants(prompt, element) {
      if (has_class(element, "popup-notification-closebutton") || has_class(element, "popup-notification-learnmore-link") || element.localName === "menulist") return false;
      // With Remember ticked, Firefox stores the deny for good.
      if (has_class(element, "popup-notification-secondary-button")) return !DENYING_PROMPTS.has(prompt.getAttribute("popupid")) || remembers(prompt);
      return true;
    }

    // The popup-blocked bar's Options button waits too: its open menu takes the window's keys, and the accesskey of Allow pop-ups would grant on a stray key. The close button and the links dismiss the bar, run a callback that grants nothing in Firefox 161, or open a help page.
    const bar_grants = (_bar, element) => element.classList.contains("notification-button");

    // Firefox disables a bar's buttons for a moment after it shows and on each window focus. A pick then says so, as it does for a doorhanger. The click is never replaced by the button's callback, so Firefox's own check stays.
    const bar_waits = (element) => element.disabled === true && bar_of(element) !== null;

    const remembers = (prompt) => prompt.querySelector(".popup-notification-checkbox")?.hasAttribute("checked") ?? false;

    // The downloads panel sits in the browser window's own document. The Library and about:downloads hold the same list in their own.
    const in_downloads_panel = (win, element) => window_type(win) === BROWSER && element.ownerDocument === win.document;

    // A pick of a Library or about:downloads row only chooses it, and the user's own Enter there opens the file. A pick of a panel row opens its file, which waits, or the blocked-download view for a row Firefox holds back, which does not.
    function download_grants(win, element) {
      if (element.id === "downloadsHistory" || element.id === "downloadsPanel-blockedSubview-deleteButton" || has_class(element, "subviewbutton-back")) return false;
      const row = closest_of(element, (at) => at.localName === "richlistitem");
      if (!row) return true;
      const blocked = row.hasAttribute("verdict");
      if (element === row) return in_downloads_panel(win, element) && !(blocked && has_class(row, "temporary-block"));
      if (!has_class(element, "downloadButton")) return true;
      return !(AT_ONCE_DOWNLOAD_ICONS.some((icon) => has_class(element, icon)) || (has_class(element, "downloadIconShow") && !blocked));
    }

    // Firefox ignores a doorhanger button for a moment after the prompt shows, and each early click makes that wait longer. Its Block buttons skip the wait.
    function prompt_waits(element) {
      const prompt = prompt_of(element);
      if (!prompt) return false;
      const notification = notification_of(prompt);
      if (!notification) return true;
      const action = has_class(element, "popup-notification-primary-button") ? notification.mainAction : has_class(element, "popup-notification-secondary-button") ? notification.secondaryActions?.[0] : undefined;
      if (!action || action.disableSecurityDelay) return false;
      return !(ChromeUtils.now() - (notification.timeShown ?? Infinity) >= security_delay_ms());
    }

    // How long Firefox ignores a new doorhanger's buttons. A grant's mark is a new prompt too, so an Enter counts only once it has shown that long.
    // Never under MIN_DWELL_MS: with the pref at 0 an Enter the user meant for the page would still grant.
    const MIN_DWELL_MS = 500;
    function security_delay_ms() {
      try {
        return Math.max(MIN_DWELL_MS, Services.prefs.getIntPref(SECURITY_DELAY_PREF, MIN_DWELL_MS));
      } catch (_) {
        return MIN_DWELL_MS;
      }
    }

    // ---- Confirm: a grant waits for the user's Enter in its window.

    const CONFIRM_MS = 15000;
    // Short enough to sit above the control inside its prompt: a longer note runs past the panel's edge, which cuts it.
    const CONFIRM_TEXT = "Enter";
    // The height of the note above a marked control, with its padding and border.
    const NOTE_PX = 20;
    // The mark's own look, inline in a layer with no sheet: the extension's label sheet and theme colors never reach it, so a compromised extension cannot hide or fake the note over a grant.
    const CONFIRM_FRAME_STYLE = "outline: 3px solid #ffd000; outline-offset: 2px; border-radius: 3px;";
    const CONFIRM_NOTE_STYLE = "box-sizing: border-box; height: 20px; padding: 1px 4px; border: 1px solid #000000; border-radius: 3px; background: #ffd000; color: #000000; font: bold 12px/16px monospace; white-space: nowrap; opacity: 1; visibility: visible; display: block;";
    let confirming = null;

    function end_confirm() {
      const ended = confirming;
      if (!ended) return;
      confirming = null;
      undo_all(ended);
    }

    // What a grant must still be when Enter comes: the same prompt, the same download in the blocked-download view, and the same control and row state.
    function identity_of(win, element) {
      const prompt = prompt_of(element);
      const row = closest_of(element, (at) => at.localName === "richlistitem");
      const in_blocked_view = closest_of(element, (at) => at.id === "downloadsPanel-blockedSubview");
      const bar = bar_of(element);
      return {
        bar,
        notification: prompt ? notification_of(prompt) : undefined,
        download: in_blocked_view ? win.document.getElementById("downloadsListBox")?.selectedItem : undefined,
        text: JSON.stringify([element.id, element.className, element.getAttribute("command"), element.getAttribute("dlgtype"), prompt?.getAttribute("popupid"), bar?.getAttribute("value"), row?.getAttribute("state"), row?.getAttribute("verdict"), element.hasAttribute("pressed")]),
      };
    }

    const READY = "ready";
    const WAITS = "waits";
    const GONE = "gone";
    function confirm_state({ win, target, identity, page }) {
      const { element, drawn } = target;
      if (win.closed || Services.focus.activeWindow !== win || !enabled_by_pref() || !core.may_act(win) || core.keys_held_by(win) !== KEY_OWNER) return GONE;
      // The route's frame script checks the element itself when the confirmed pick reaches it.
      if (!element) return page?.remote && tabs_of(win)?.selectedBrowser === page.browser && page.browser.innerWindowID === page.inner ? READY : GONE;
      if (!element.isConnected || element.hidden || !element.checkVisibility()) return GONE;
      const now = identity_of(win, element);
      if (now.bar !== identity.bar || now.notification !== identity.notification || now.download !== identity.download || now.text !== identity.text || moved(win, element, drawn)) return GONE;
      if (target.urlbar && !urlbar_same(target)) return GONE;
      // A dialog keeps its accept button disabled for a moment, as a doorhanger ignores its own: Enter then does nothing, and the next Enter tries again.
      if (!usable(element) || prompt_waits(element)) return WAITS;
      return READY;
    }

    // Times in ms since the epoch. An event's timeStamp counts from the start of its target's window, and a dialog frame's window starts long after the browser window that shows the mark.
    const time_now = (win) => win.performance.timeOrigin + win.performance.now();
    const time_of = (event, win) => ((event.originalTarget?.ownerDocument ?? event.originalTarget)?.defaultView ?? win).performance.timeOrigin + event.timeStamp;

    // Marks the control with a frame and a note, and holds the window's keys until Enter, another key or any end. False, with no mark, while another feature holds the window.
    // `then` is what the user's Enter runs: for a target here it takes no argument, and for a target in a content process it takes the frame script's reply to the confirmed pick. Without it Enter runs the click of `run_target`.
    function begin_confirm(win, target, look, then) {
      end_confirm();
      const shown_at = time_now(win);
      confirming = { win, target, page: look.page, then, identity: target.element ? identity_of(win, target.element) : undefined, shown_at, counts_at: shown_at + security_delay_ms(), undo: [] };
      if (!core.hold_keys(win, KEY_OWNER)) {
        end_confirm();
        return false;
      }
      confirming.undo.push(() => core.release_keys(win, KEY_OWNER));
      try {
        add_confirm_parts(win, target, look);
      } catch (error) {
        end_confirm();
        throw error;
      }
      return true;
    }

    function add_confirm_parts(win, target, { panel, frame_win, page, urlbar }) {
      const doc = win.document;
      const panel_view = target.place === "panel" ? (panel?.view ?? urlbar?.view.panel) : undefined;
      const in_panel = panel_view !== undefined;
      const layer = make_layer(doc, "", !in_panel, page_look(page) ? PAGE_HOST_CLASS : HOST_CLASS);
      if (in_panel) panel_view.prepend(layer.host);
      else doc.documentElement.append(layer.host);
      confirming.undo.push(() => layer.host.remove());
      const box = target.element ? window_box(win, target.element) : target.drawn;
      const origin = in_panel ? layer.host.getBoundingClientRect() : { left: 0, top: 0 };
      // The note over a target in a content process stays inside the tab's content area, as its labels do, so it never covers the toolbars.
      const min_top = target.element ? 0 : Math.round(page.browser.getBoundingClientRect().top);
      const position = in_panel ? "absolute" : "fixed";
      const left = Math.round(box.left - origin.left);
      const top = Math.round(box.top - origin.top);
      const frame = doc.createElementNS(HTML, "div");
      frame.className = "desertfox-confirm";
      frame.style.cssText = `position: ${position}; left: ${left}px; top: ${top}px; width: ${Math.round(box.width)}px; height: ${Math.round(box.height)}px; ${CONFIRM_FRAME_STYLE}`;
      const note = label_node(doc, CONFIRM_TEXT, 0);
      // nowrap: the layer inside a panel has no width, so a note that may wrap breaks after each word.
      // Above the control, inside the panel or dialog it sits in: below it the panel's edge cuts the note, and on it the note hides what Enter grants.
      note.style.cssText = `position: ${position}; left: ${Math.max(0, left)}px; top: ${Math.max(min_top, top - NOTE_PX)}px; ${CONFIRM_NOTE_STYLE}`;
      layer.box.replaceChildren(frame, note);

      const ends = () => end_confirm();
      for (const type of ["mousedown", "deactivate", "TabSelect"]) listen(confirming, win, type, ends);
      listen_for_own_window(confirming, win, ["resize", "unload"], ends);
      if (frame_win) for (const type of ["mousedown", "unload"]) listen(confirming, frame_win, type, ends);
      // A click in the page lands in its own document, as in a dialog.
      if (page?.doc) for (const type of ["mousedown", "pagehide"]) listen(confirming, page.doc.defaultView, type, ends);
      if (page?.remote) {
        confirming.undo.push(page.remote.on_gone(ends));
        confirming.undo.push(() => take_remote(page)?.clear());
      }
      if (panel) listen(confirming, panel.panel, "popuphidden", (event) => event.target === panel.panel && end_confirm(), false);
      if (urlbar) watch_results(confirming, urlbar, ends);
      const timer = win.setTimeout(ends, CONFIRM_MS);
      confirming.undo.push(() => win.clearTimeout(timer));
      const { element } = target;
      if (!element) return;
      // A download that finishes or is unblocked elsewhere changes its row, and a doorhanger reuses its element for the next prompt.
      // about:processes rewrites a kill button's class every 2 s, mostly to the value it had, so only a value that differs from the one before the records ends the mark.
      const observer = new win.MutationObserver((records) => {
        if (changed_since(records)) ends();
      });
      const row = closest_of(element, (at) => at.localName === "richlistitem");
      if (row === element) observer.observe(element, { attributes: true, attributeOldValue: true, attributeFilter: ["state", "verdict", "hidden"] });
      else {
        observer.observe(element, { attributes: true, attributeOldValue: true, attributeFilter: ["class", "command", "hidden", "id", "pressed"] });
        if (row) observer.observe(row, { attributes: true, attributeOldValue: true, attributeFilter: ["state", "verdict"] });
      }
      const prompt = prompt_of(element);
      if (prompt) observer.observe(prompt, { attributes: true, attributeOldValue: true, attributeFilter: ["popupid", "hidden"] });
      const bar = bar_of(element);
      if (bar) observer.observe(bar, { attributes: true, attributeOldValue: true, attributeFilter: ["value", "hidden"] });
      confirming.undo.push(() => observer.disconnect());
    }

    // Whether an attribute in the records holds another value now than before the first record that names it. Records that are missing count as a change.
    function changed_since(records) {
      if (!records?.length) return true;
      const first = [];
      for (const { target, attributeName, oldValue } of records) if (!first.some((one) => one.target === target && one.name === attributeName)) first.push({ target, name: attributeName, oldValue });
      return first.some((one) => one.oldValue !== one.target.getAttribute(one.name));
    }

    // While a grant waits, each key in its window is the confirm's: Enter confirms, any other key cancels, and none goes on to Firefox or the page.
    // Only the user's own key counts. A key a script made is not trusted. A key pressed before the mark showed, or held down since, does nothing.
    // A key while the mark is new cancels: the user may have meant it for what was there before, as when tapping Enter through a page.
    function on_confirm_key(event) {
      if (!event.isTrusted || event.isComposing || MODIFIER_KEYS.has(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const pressed_at = time_of(event, confirming.win);
      if (event.repeat || pressed_at < confirming.shown_at) return;
      if (pressed_at < confirming.counts_at || event.key !== "Enter" || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return end_confirm();
      const asked = confirming;
      const state = confirm_state(asked);
      if (state === WAITS) return;
      // The only `confirmed: true` the route ever sends: this Enter of the user's own.
      const remote = state === READY && !asked.target.element ? take_remote(asked.page) : undefined;
      end_confirm();
      if (remote) {
        void remote.pick(asked.target.remote_id, true, asked.target.remote_read).then((picked) => (picked.ok ? asked.then?.(picked) : core.log_once(`a confirmed pick in a page did not run: ${picked.error}`)));
        remote.clear();
      } else if (state === READY && asked.target.element) {
        if (asked.then) asked.then();
        else run_target(asked.win, asked.target);
      }
    }

    // ---- Pick.

    // The drawn target a pick names in `owner`, the session the caller holds, or the refusal.
    function drawn_target(owner, tag, id) {
      if (!owner || owner.tag !== tag) return { error: "The hints have ended" };
      const target = owner.targets.get(id);
      return target?.drawn ? { target } : { error: "No such hint" };
    }

    // A pick of a control that grants something waits for the user's Enter. Any other runs at once, after Firefox's own delay on a doorhanger button.
    // On a page of Firefox's own and on a doorhanger the pick must also name the label the user's keys spelled, and a link action opens or copies the link's web address here.
    function pick({ session: tag, id, rapid: stays }) {
      if (session?.tag === tag && session.page?.action === ITEM_ACTION) return pick_list(id);
      const { target, error } = drawn_target(session, tag, id);
      if (error) return { ok: false, error };
      const { element, drawn } = target;
      const { win, look, keyed, page } = session;
      // The extension holds the Space toggle, so it says at each pick whether the session stays. An extension without `rt` sends none, and the session keeps what its start chose.
      if (page && (stays === 0 || stays === 1) && RAPID_ACTIONS.includes(page.action)) page.rapid = stays === 1;
      // A copy always needs the spelled label, whatever kind of session it runs in: a copy puts a page's text on the clipboard, so a request alone never makes one. Every page session, an inspect pick included, already spells its keys.
      const named_by_keys = !(session.spelled_keys || COPY_ACTIONS.includes(page?.action)) || spelled(session, id);
      // A rapid session stays open after a pick, with what the user typed forgotten until the extension draws every label again.
      const rapid = page?.rapid === true;
      const remote = element ? undefined : rapid ? page.remote : take_remote(page);
      const picked_by_text = session.query !== undefined && session.last_token !== "<Enter>";
      const owner = session;
      if (rapid) forget_typed(session);
      else end_session(false);
      if (picked_by_text && !rapid) start_grace(win);
      if (!named_by_keys) {
        if (!rapid) remote?.clear();
        return { ok: false, error: "The keys typed do not name this hint" };
      }
      if (rapid) void read_late(owner);
      // A copy after Space turned rapid off still joins the list the earlier picks made, as in content hint mode.
      const keep = page?.action === "yank" && page.filter !== undefined ? (address) => keep_yank(rapid || owner.picked ? owner : undefined, tag, address, win) : undefined;
      if (target.tree_row) {
        if (tree_row_moved(win, target)) return { ok: false, error: "The hint's target moved" };
        return page && page.action !== "follow" ? run_link(win, row_address(target), page.action, keep) : pick_tree_row(win, target);
      }
      if (!element) return content_pick(win, target, look, page, remote, keep);
      if (win.closed || !element.isConnected) return { ok: false, error: "The hint's target is gone" };
      if (bar_waits(element)) return { ok: false, error: "The prompt is not ready yet" };
      if (!usable(element)) return { ok: false, error: "The hint's target is gone" };
      if (moved(win, element, drawn) || (target.urlbar && !urlbar_same(target))) return { ok: false, error: "The hint's target moved" };
      if (page?.action === "focus") {
        focus_target(element);
        return { ok: true };
      }
      if (GRAB_ACTIONS.includes(page?.action)) return pick_grab(win, target, look, page, keyed);
      if (VISUAL_ACTIONS.includes(page?.action)) return start_visual(win, element, page);
      if (page?.action === INSPECT_ACTION) return inspect_own_frame(win, element, page);
      if (TEXT_ACTIONS.includes(page?.action)) return keyed ? copy_text_of(win, element, page.action) : { ok: false, error: "Type the hint key to pick this" };
      if (page?.action === IMAGE_ACTION) return keyed ? copy_image_of(win, element) : { ok: false, error: "Type the hint key to pick this" };
      // A hover is a pointer move and changes nothing, so it runs at once on any target. On a parent-process about: page the events are trusted, because code with the system principal makes them, whatever principal the page's window has, so a page that acts on a hover alone would act here.
      if (page?.action === "hover") return pointer_events(element, HOVER_STEPS) ? { ok: true } : { ok: false, error: "The hint's target is covered" };
      if (page?.action === CONTEXT_MENU_ACTION) return open_context_menu(element) ? { ok: true } : { ok: false, error: "The hint's target is covered" };
      // A double click and a download always wait for the user's Enter, whatever the target is. The rule sits here and not in the page rows: a row tests only the element it is given, and a double click on a plain box acts as a click on it.
      if (ALWAYS_ENTER_ACTIONS.includes(page?.action)) {
        const marked_address = page.action === "download" ? target_address(element, page.filter) : undefined;
        if (page.action === "download" && marked_address === undefined) return { ok: false, error: "The link has no web address" };
        if (!keyed) return { ok: false, error: "Type the hint key to pick this" };
        // The address is the one marked, so a page that swaps it before the Enter saves nothing.
        const then = page.action === "download" ? () => (target_address(element, page.filter) === marked_address ? save_link(win, marked_address) : core.log_once("a download was left alone: the link changed")) : () => pointer_events(element, DOUBLE_CLICK_STEPS);
        if (!begin_confirm(win, target, look, then)) return { ok: false, error: "Another feature holds the window's keys" };
        return { ok: true };
      }
      if (page && page.action !== "follow") return run_link(win, page.sidebar ? row_address(target) : page.urlbar ? urlbar_address(target) : target_address(element, page.filter), page.action, keep);
      if (grants(win, element) || (WRAPPER_FILTERS.includes(page?.filter) && (in_grant(win, element) || holds_grant(win, element)))) {
        // A control can come to grant after the collect, as when a prompt's Remember is ticked.
        if (!keyed) return { ok: false, error: "Type the hint key to pick this" };
        if (!begin_confirm(win, target, look)) return { ok: false, error: "Another feature holds the window's keys" };
        return { ok: true };
      }
      if (prompt_waits(element)) return { ok: false, error: "The prompt is not ready yet" };
      run_target(win, target);
      return { ok: true };
    }

    // Starts the module's caret or visual mode on the picked text. The mode checks that the window may act and that this tab is the selected one. Here the element must also belong to the page the session labelled, still the selected tab's page.
    function start_visual(win, element, page) {
      const tabs = tabs_of(win);
      const browser = tabs?.selectedBrowser;
      if (!browser || page_document(browser) !== page.doc || element.ownerDocument !== page.doc) return { ok: false, error: "The page changed" };
      const started = core.run_command(page.action === "caret" ? "mode.caret" : "mode.visual", page.action === "caret" ? {} : { line: 0 }, { window: win, browser, tab: tabs.selectedTab, target: element });
      return started ? { ok: true } : { ok: false, error: "Caret and visual mode are not here" };
    }

    // A list pick starts item mode, which reads the list and changes nothing, so it needs no Enter. The extension picks a lone list at once with no label, so that target was never drawn, and it alone may skip the spelled label.
    function pick_list(id) {
      const { win, page, targets } = session;
      const target = targets.get(id);
      const lone = targets.size === 1 && target !== undefined;
      const named = target?.drawn !== undefined && spelled(session, id);
      end_session(false);
      if (!target || !(lone || named)) return { ok: false, error: target ? "The keys typed do not name this hint" : "No such hint" };
      const { element } = target;
      const browser = tabs_of(win)?.selectedBrowser;
      if (!element) {
        if (win.closed || browser !== page.browser || browser.innerWindowID !== page.inner || content_kind(browser) !== "restricted") return { ok: false, error: "The page changed" };
        const started = core.run_command("mode.item", {}, { window: win, browser, tab: tabs_of(win).selectedTab, target: { content_list: target.remote_id, inner: page.inner } });
        return started ? { ok: true } : { ok: false, error: "Item mode is not here" };
      }
      if (win.closed || !element.isConnected || !browser || page_document(browser) !== page.doc || element.ownerDocument !== page.doc) return { ok: false, error: "The page changed" };
      const started = core.run_command("mode.item", {}, { window: win, browser, tab: tabs_of(win).selectedTab, target: element });
      return started ? { ok: true } : { ok: false, error: "Item mode is not here" };
    }

    // A key of item mode presses an element of its item as a pick would (`press` in the page hint entry): an element that grants waits for the user's Enter, and any other runs at once. Only the user's own key reaches it, and only on a page of this file's allowlist.
    function press(win, element) {
      if (!core.may_act(win) || win.closed || !element?.isConnected || !page_row(element.ownerDocument) || !usable(element)) return false;
      const box = window_box(win, element);
      const target = { element, kind: kind_of(element), box, drawn: box, place: "window" };
      if (grants(win, element)) return begin_confirm(win, target, { page: { doc: element.ownerDocument } });
      if (prompt_waits(element)) return false;
      run_target(win, target);
      return true;
    }

    // A key of item mode on a restricted host presses the element its frame script holds. Every such press here waits for the user's Enter: a plain link and a field act at once in the frame script and never come here.
    // `box` is the element's box in the window, from item mode's checked reply. `remote` is item mode's own end of the press, whose `pick(id, true)` the user's Enter alone calls, as for a hint in a page (`on_confirm_key`).
    function press_content(win, browser, box, remote) {
      if (!core.may_act(win) || win.closed || tabs_of(win)?.selectedBrowser !== browser || content_kind(browser) !== "restricted" || typeof remote?.pick !== "function") return false;
      const target = { remote_id: 0, box, drawn: box, place: "window", grants: true };
      return begin_confirm(win, target, { page: { browser, inner: browser.innerWindowID, remote } });
    }

    // A key of item mode opens the web link of a row: in a background tab, or here (this tab's page goes). Only a web address of an `a` element on a page of this file's allowlist, and only the user's own key reaches it.
    function open_link(win, element, where) {
      if (!core.may_act(win) || win.closed || !element?.isConnected || !page_row(element.ownerDocument) || (where !== "here" && where !== "background")) return false;
      return open_address_in(win, web_address(element), where);
    }

    // The same for an address the item feature's frame script sent from a restricted host: foreign input, so the content route checks it first.
    function open_content_link(win, browser, address, where) {
      if (!core.may_act(win) || win.closed || tabs_of(win)?.selectedBrowser !== browser || content_kind(browser) !== "restricted" || (where !== "here" && where !== "background")) return false;
      return open_address_in(win, core.content_pages()?.web_address?.(address), where);
    }

    function open_address_in(win, address, where) {
      if (address === undefined) return false;
      if (where === "background") return run_link(win, address, "background").ok;
      const open_in = win.openLinkIn ?? win.wrappedJSObject?.openLinkIn;
      if (typeof open_in !== "function") return false;
      const user_context_id = tabs_of(win)?.selectedTab?.userContextId ?? 0;
      open_in.call(win, address, "current", { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({ userContextId: user_context_id }), userContextId: user_context_id, private: PrivateBrowsingUtils.isWindowPrivate(win) });
      return true;
    }

    // Starts the media mode on the picked element of the selected tab's page, through the media feature's own command. The reference came from the module's frame script, and the media frame script takes it only for a video or audio element of that page.
    function start_media_mode(win, browser, ref) {
      const started = core.run_command("media.act", { action: "enter" }, { window: win, browser, tab: tabs_of(win).selectedTab, pin: ref });
      return started ? { ok: true } : { ok: false, error: "The media mode is not here" };
    }

    // Opens the docked inspector on a frame element of this process's page, the same way `inspect_frame` does for a reference the frame script made.
    function inspect_own_frame(win, element, page) {
      const browser = tabs_of(win)?.selectedBrowser;
      if (!browser || page_document(browser) !== page.doc || element.ownerDocument !== page.doc) return Promise.resolve({ ok: false, error: "The page changed" });
      const { ContentDOMReference } = ChromeUtils.importESModule("resource://gre/modules/ContentDOMReference.sys.mjs");
      return inspect_frame(win, browser, ContentDOMReference.get(element));
    }

    // Opens the docked inspector on the element `ref` names, for a frame the user picked on the selected tab. The reference came from the module's own code (here or the frame script), never from a page or the extension. It opens the inspector and changes no stored state, so it needs no Enter.
    // Firefox's own menu hides Inspect when an enterprise policy locks `devtools.chrome.enabled` off and the page is the system's, so this refuses there too. `inspectNode` returns nothing and shows nothing when DevTools is off, so that case is read first.
    async function inspect_frame(win, browser, ref) {
      if (win.closed || !core.may_act(win) || tabs_of(win)?.selectedBrowser !== browser) return { ok: false, error: "The page changed" };
      // The reference must name an element of the picked tab's own page, so a forged one never points at another tab's frame.
      if (typeof ref !== "object" || ref === null || win.BrowsingContext?.get(ref.browsingContextId)?.top !== browser.browsingContext) return { ok: false, error: "The page changed" };
      const { DevToolsShim } = ChromeUtils.importESModule("chrome://devtools-startup/content/DevToolsShim.sys.mjs");
      if (!DevToolsShim.isEnabled() || !Services.prefs.getBoolPref("devtools.inspector.enabled", true)) return { ok: false, error: "DevTools is turned off" };
      const locked_off = Services.prefs.prefIsLocked(DEVTOOLS_CHROME_PREF) && !Services.prefs.getBoolPref(DEVTOOLS_CHROME_PREF, false);
      if (locked_off && browser.contentPrincipal?.isSystemPrincipal !== false) return { ok: false, error: "DevTools is locked off for this page" };
      try {
        await DevToolsShim.inspectNode(tabs_of(win).selectedTab, ref);
        return { ok: true };
      } catch (error) {
        core.log_once(`the inspector did not open: ${error}`);
        return { ok: false, error: "The inspector did not open" };
      }
    }
    const DEVTOOLS_CHROME_PREF = "devtools.chrome.enabled";

    // A box or a heading takes the focus through a tabindex of -1 that goes with the focus, so the page's own markup stays as it was. Then j and k scroll the box.
    // A frame element takes the focus as it is and passes it on into its page, so it gets no tabindex.
    function focus_target(element) {
      if (!element.matches(FRAME_ELEMENTS) && !element.hasAttribute("tabindex") && element.tabIndex < 0) {
        element.setAttribute("tabindex", "-1");
        element.addEventListener("blur", () => element.removeAttribute("tabindex"), { once: true });
      }
      element.focus();
    }

    // `every` and `prose` label wrappers, not only controls. A click on a wrapper reaches its own handlers, which may act on a control inside, so a wrapper that holds a grant, or sits in one, waits for Enter as that control does.
    const WRAPPER_FILTERS = ["every", "prose"];
    // The same from outside: a click on a box inside a control that grants reaches the control, and so does a click on the text of a label whose control grants. The walk goes up through slots and shadow hosts, tests element nodes only, and tests each label it passes, since a label outside a shadow root still activates its control.
    function in_grant(win, element) {
      for (let at = element; at; at = at.assignedSlot ?? at.parentNode ?? at.host) {
        if (at.nodeType !== 1) continue;
        if (grants(win, at) || (at.localName === "label" && at.control && grants(win, at.control))) return true;
      }
      return false;
    }
    const holds_grant = (win, element) => [...every_under(element), ...(shadow_of(element) ? every_under(shadow_of(element)) : [])].some((inner) => grants(win, inner));

    // A pick of a target in a content process: the route's frame script checks and runs it, and a link action brings back the link's address. A grant only marks it here.
    async function content_pick(win, target, look, page, remote, keep) {
      if (!remote) return { ok: false, error: "The hints have ended" };
      if (GRAB_ACTIONS.includes(page.action)) return content_pick_grab(win, target, look, page, remote);
      const always_enter = ALWAYS_ENTER_ACTIONS.includes(page.action);
      if ((target.grants && page.action === "follow") || always_enter) {
        // The frame script holds the same rule, so a pick sent without the Enter fails there too. After the Enter a download brings back the address, which is saved here.
        const then = always_enter && page.action === "download" ? (picked) => (tabs_of(win)?.selectedBrowser === page.browser ? save_link(win, picked.href) : core.log_once("a download was left alone: the page changed")) : undefined;
        if (begin_confirm(win, target, { ...look, page: { ...page, remote } }, then)) return { ok: true };
        remote.clear();
        return { ok: false, error: "Another feature holds the window's keys" };
      }
      const reply = remote.pick(target.remote_id, false, target.remote_read);
      if (page.rapid !== true) remote.clear();
      const picked = await reply;
      if (!picked.ok || page.action === "follow" || page.action === "focus" || page.action === "hover" || page.action === CONTEXT_MENU_ACTION) return { ok: picked.ok, ...(picked.error !== undefined && { error: picked.error }) };
      if (tabs_of(win)?.selectedBrowser !== page.browser) return { ok: false, error: "The page changed" };
      if (page.action === INSPECT_ACTION) return inspect_frame(win, page.browser, picked.ref);
      if (page.action === MEDIA_MODE_ACTION) return start_media_mode(win, page.browser, picked.ref);
      if (TEXT_ACTIONS.includes(page.action)) return copy_string(win, picked.text);
      if (page.action === IMAGE_ACTION) return copy_png(win, picked.png);
      return run_link(win, picked.href, page.action, keep);
    }

    // ---- Grab: `;gg` in two passes, the source and then where it goes. Only the second pick changes the page, so only it waits for the user's Enter.

    const GRAB_ACTION = "grab";
    // `grab_move` holds the source in the grab feature's mode, which moves it with the keys and drops it on the user's Enter.
    const GRAB_MOVE_ACTION = "grab_move";
    const GRAB_ACTIONS = [GRAB_ACTION, GRAB_MOVE_ACTION];
    // What a grab starts from, GRAB_SOURCE_FILTERS of the protocol.
    const GRAB_SOURCES = ["draggable", "buttons", "every", "prose", "inputs", "images", "media"];
    const GRAB_IGNORED = "This page ignores a synthetic drag";
    // Firefox's own pages reorder by drag only in a `moz-reorderable-list`, whose attributes name the items it moves and the part of each that starts a drag. about:addons has none, so `;gg` refuses there.
    const REORDER_LIST = "moz-reorderable-list";
    // The items as the list finds them: the elements its slot takes, or inside them the first level that matches. about:preferences puts the list in a shadow root and its items in the light DOM of the host.
    function reorder_items(list) {
      const selector = list.getAttribute("itemselector") || "li";
      const slot = shadow_of(list)?.querySelector("slot");
      const collect = (elements) =>
        elements.flatMap((element) => {
          if (element.matches(selector)) return [element];
          const nested = [...(shadow_of(element) ?? element).querySelectorAll(selector)];
          return nested.length > 0 ? nested : collect([...(element.localName === "slot" ? element.assignedElements() : element.children)]);
        });
      try {
        return collect(slot ? slot.assignedElements() : [...list.children]);
      } catch (_) {
        return [];
      }
    }
    // The part of an item the list starts a drag from, found as the list finds it. The list marks that part draggable once it set up.
    function drag_handle(list, item) {
      const selector = list.getAttribute("dragselector");
      try {
        const handle = !selector || item.matches(selector) ? item : (shadow_of(item) ?? item).querySelector(selector);
        return handle?.getAttribute("draggable") === "true" ? handle : undefined;
      } catch (_) {
        return undefined;
      }
    }
    // The handles of every reorderable list, or with a `source` the other items of its own list. Every target is silent: no text of a grab leaves the module.
    function grab_targets(win, doc, source) {
      const lists = deep_all(doc, REORDER_LIST);
      let elements;
      if (source === undefined) elements = lists.flatMap((list) => reorder_items(list).map((item) => drag_handle(list, item)).filter(Boolean));
      else {
        // The source's list is the one whose items hold it: the items are slotted, so the list is no ancestor of theirs.
        const items = lists.map(reorder_items).find((each) => each.some((item) => holds(item, source))) ?? [];
        elements = items.filter((item) => !holds(item, source));
      }
      return visible_targets(win, elements).map((target) => ({ ...target, silent: true }));
    }

    function pick_grab(win, target, look, page, keyed) {
      if (!keyed) return { ok: false, error: "Type the hint key to pick this" };
      if (page.action === GRAB_MOVE_ACTION) return hold_grab(win, page, target.element);
      if (page.filter !== "drop") return begin_grab_target(win, page, target.element);
      if (!begin_confirm(win, target, look, () => drop_grab(win, page, target.element))) return { ok: false, error: "Another feature holds the window's keys" };
      return { ok: true };
    }

    // The target pass on a page in a content process. Its frame script holds the source, and drops only on a pick with the user's Enter.
    async function content_pick_grab(win, target, look, page, remote) {
      if (page.filter === "drop") {
        if (begin_confirm(win, target, { ...look, page: { ...page, remote } }, (picked) => tabs_of(win)?.selectedBrowser === page.browser && tell_grab(win, picked.dropped))) return { ok: true };
        remote.clear();
        return { ok: false, error: "Another feature holds the window's keys" };
      }
      const reply = remote.pick(target.remote_id, false);
      remote.clear();
      const picked = await reply;
      if (!picked.ok) return { ok: false, error: picked.error };
      if (page.action !== GRAB_MOVE_ACTION) return begin_grab_target(win, page, true);
      // The frame script pressed the source. The mode takes the keys only while the tab still shows the page the labels marked, and lets it go otherwise.
      const held = core.grab?.()?.hold_remote?.(win, page.browser, page.inner);
      return held ?? { ok: false, error: GRAB_IGNORED };
    }

    // The source of `;Gg` on a page of this process, on the page the labels marked, still the selected tab's.
    function hold_grab(win, page, element) {
      const browser = tabs_of(win)?.selectedBrowser;
      if (!browser || page_document(browser) !== page.doc || element.ownerDocument !== page.doc) return { ok: false, error: "The page changed" };
      const held = core.grab?.()?.hold?.(win, browser, element);
      return held ?? { ok: false, error: GRAB_IGNORED };
    }

    // The start of the target pass, made here on the user's own pick of the source, for the page the source is on. The extension gets only its token, as the pick's answer. `source` is the element here, or true where the frame script holds it.
    function begin_grab_target(win, page, source) {
      const browser = tabs_of(win)?.selectedBrowser;
      const doc = page_document(browser);
      if (!browser || (page.doc !== undefined ? doc !== page.doc : browser !== page.browser || browser.innerWindowID !== page.inner)) return { ok: false, error: "The page changed" };
      begin_start(win, { page: { browser, inner: browser.innerWindowID, doc, kind: doc ? undefined : content_kind(browser), keys: "", count: 0, grab: source }, quiet: true });
      return starting?.win === win && starting.page.grab === source ? { ok: true, value: String(starting.token) } : { ok: false, error: "Another feature holds the window's keys" };
    }

    // The user's Enter on the target. The source and the target are elements the two passes drew, and both must still be on the page the labels marked, which is still the selected tab's.
    function drop_grab(win, page, target) {
      const source = page.grab;
      const tab = tabs_of(win)?.selectedTab;
      const doc = page_document(tabs_of(win)?.selectedBrowser);
      if (!doc || doc !== page.doc || !source?.isConnected || !target.isConnected || source.ownerDocument !== doc || target.ownerDocument !== doc) return core.log_once("a grab was left alone: the page changed");
      const grab = core.grab?.();
      if (!grab) return core.log_once("a grab was left alone: the grab feature is off");
      grab.drag(source, target).then(
        (dropped) => tell_grab(win, dropped, tab),
        (error) => core.log_once(`a grab failed: ${error}`),
      );
    }

    // The notice of a drop names a fixed text, as the web's toast does. The page's reaction is read only as whether it took the drop.
    // The notice belongs to the tab the grab started on, so it shows nothing when the user has switched tabs since.
    function tell_grab(win, dropped, tab = tabs_of(win)?.selectedTab) {
      let tab_id;
      try {
        if (tabs_of(win).selectedTab !== tab) return;
        tab_id = ExtensionParent.apiManager.global.tabTracker.getId(tab);
      } catch (_) {
        return;
      }
      send("notice.show", { tab_id, notice: dropped === true ? "grab_dropped" : "grab_ignored" });
    }

    // After a rapid pick the keys typed name nothing, and the next keys count only once the labels have been drawn again.
    function forget_typed(owner) {
      owner.typed = "";
      // Only in text mode: a label pick can come after the first key of the next label.
      if (owner.text !== undefined) owner.spelling = "";
      owner.text = undefined;
      owner.query = undefined;
      owner.active = undefined;
      owner.counted_token = undefined;
      owner.typed_at = 0;
      owner.counts_at = time_now(owner.win) + LABELS_SEEN_MS;
    }

    // The addresses a copy session picked, in order, each once. The extension asks for them with `page_links.read` right after the pick, and they leave the module with that read.
    function keep_yank(owner, tag, address, win) {
      const picked = owner?.picked ?? [];
      if (!picked.some(([kept]) => kept === address)) picked.push([address, ""]);
      if (owner) owner.picked = picked;
      core.keep_picked_links(tag, picked, tabs_of(win)?.selectedTab);
    }

    const box_moved = (drawn, now) => Math.abs(now.left - drawn.left) > MOVED_PX || Math.abs(now.top - drawn.top) > MOVED_PX;
    const moved = (win, element, drawn) => box_moved(drawn, window_box(win, element));

    const tabs_of = (win) => win.gBrowser ?? win.wrappedJSObject?.gBrowser;

    function run_target(win, { element, kind }) {
      const tabs = tabs_of(win);
      // Typed on the preview, a pick in the settings brings the focus there, as a mouse click does.
      if (print_settings(element.ownerDocument) && previewed_settings(win, core.focused_element(win)) === element.ownerDocument) element.focus();
      if (kind === "tab" && tabs) tabs.selectedTab = element;
      // A left press and release at the element, with no modifier, which the view's own mouse handlers turn into its pick: the press selects what a click selects, so search mode follows the pick and not the keyboard's selection.
      // A row has no click handler, and Enter needs Firefox's private selection.
      else if (kind === "urlbar_pick") pointer_events(element, URLBAR_PICK_STEPS);
      else if (kind === "row") row_main(element)?.click();
      else if (kind === "field" || kind === "preview") element.focus();
      else if (kind === "menu") element.open = true;
      else if (kind === "download") choose_download(win, element);
      // The radio's <command> reads the group's choice, so the radio is chosen first. Page Info's permission rows work this way.
      else if (kind === "radio" && command_of(element)) {
        element.radioGroup.selectedItem = element;
        element.doCommand();
      }
      // A click on a button with a stale `disabled` does nothing, so a button that runs a <command> runs it.
      else if (command_of(element)) element.doCommand();
      else element.click();
    }

    // The downloads panel acts on a click in a row's main area, on the row the list has chosen, and only with the focus in the list. A click on the row itself does nothing.
    // The Library and about:downloads act on a double click, so a pick there only chooses the row, and Enter then opens it.
    function choose_download(win, row) {
      const list = row.parentNode;
      if (!holds(list, core.focused_element(win))) list.focus();
      list.selectedItem = row;
      if (in_downloads_panel(win, row)) row.querySelector(".downloadMainArea")?.click();
      else list.ensureElementIsVisible?.(row);
    }

    // The pointer events of a mouse as the page's scripts see them, sent at the element's center: the same sequence as `;h` and `;2` send on a web page. On a parent-process about: page they are trusted, since code with the system principal makes them, whatever principal the page's window has. A CSS :hover rule does not set either way. A double click is two presses with the click counts 1 and 2, a click after each, then dblclick. False when something else covers the center now.
    const ENTER_STEPS = [["pointerover", 0], ["mouseover", 0], ["pointerenter", 0], ["mouseenter", 0]];
    const HOVER_STEPS = [...ENTER_STEPS, ["pointermove", 0], ["mousemove", 0]];
    const URLBAR_PICK_STEPS = [["mousedown", 1], ["mouseup", 1]];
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
      const view = element.ownerDocument.defaultView;
      if (!view || !shows_at_its_box(element.ownerDocument, element, box)) return false;
      send_pointer_events(element, view, { x: box.left + box.width / 2, y: box.top + box.height / 2 }, steps);
      return true;
    }

    // Opens Firefox's own context menu at the element's center, as a right click does, with an event Firefox treats as a real one. The window sends it, never the page, so the menu is Firefox's and no page script can start it. The point is in the element's own window, which may be a frame of the page.
    function open_context_menu(element) {
      const box = box_of(element);
      const view = element.ownerDocument.defaultView;
      if (!view || typeof view.synthesizeMouseEvent !== "function" || !shows_at_its_box(element.ownerDocument, element, box)) return false;
      view.synthesizeMouseEvent("contextmenu", box.left + box.width / 2, box.top + box.height / 2, { button: 2, buttons: 0, clickCount: 1, modifiers: 0 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false });
      return true;
    }

    // Saves a web address into the user's own download folder, as Save Link As does, with no file picker: `saveURL` with its skip-prompt flag takes the folder of the user's settings. A user who set Firefox to ask where to save still gets Firefox's own picker. The address is checked again here, whoever read it.
    function save_link(win, address) {
      if (typeof address !== "string" || !/^https?:\/\/[^\s\p{Cc}\p{Cf}]+$/iu.test(address)) return { ok: false, error: "The link has no web address" };
      const save = win.saveURL ?? win.wrappedJSObject?.saveURL;
      if (typeof save !== "function") return { ok: false, error: "This window cannot save a link" };
      const is_private = PrivateBrowsingUtils.isWindowPrivate(win);
      const principal = Services.scriptSecurityManager.createNullPrincipal({ userContextId: tabs_of(win)?.selectedTab?.userContextId ?? 0, privateBrowsingId: is_private ? 1 : 0 });
      save.call(win, address, null, null, null, true, true, null, null, null, is_private, principal);
      return { ok: true };
    }

    // ---- The copies of `ht`. The text goes from the page to the clipboard inside this process and never to the extension, so a failure names a fixed reason and no text.
    const COPY_ERRORS = { nothing: "There is nothing to copy", password: "This target holds a password field", failed: "Could not copy" };

    // At most `MAX_COPY_BYTES` of UTF-8, cut at a whole character.
    function cut_to_copy_cap(text) {
      const bytes = new TextEncoder().encode(text.slice(0, MAX_COPY_BYTES));
      if (bytes.length <= MAX_COPY_BYTES) return text.slice(0, MAX_COPY_BYTES);
      let end = MAX_COPY_BYTES;
      while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
      return new TextDecoder().decode(bytes.subarray(0, end));
    }

    function copy_string(win, text) {
      if (typeof text !== "string" || text.trim() === "") return { ok: false, error: COPY_ERRORS.nothing };
      try {
        core.copy_text(cut_to_copy_cap(text), win);
        return { ok: true };
      } catch (_) {
        return { ok: false, error: COPY_ERRORS.failed };
      }
    }

    const IMAGE_ERRORS = { not_loaded: "The image is not loaded", too_large: "The image is too large to copy" };

    // The PNG goes into the clipboard as an image, from a base64 text whose bytes the caller has not yet checked. Nothing of it goes to the extension.
    function copy_png(win, base64) {
      try {
        if (typeof base64 !== "string" || base64 === "") return { ok: false, error: COPY_ERRORS.failed };
        const bytes = ChromeUtils.base64URLDecode(base64.replace(/\+/g, "-").replace(/\//g, "_"), { padding: "ignore" });
        if (bytes.byteLength === 0) return { ok: false, error: COPY_ERRORS.failed };
        if (bytes.byteLength > MAX_IMAGE_BYTES) return { ok: false, error: IMAGE_ERRORS.too_large };
        const image = Components.classes["@mozilla.org/image/tools;1"].getService(Components.interfaces.imgITools).decodeImageFromArrayBuffer(bytes, "image/png");
        // The size the PNG declares is only known after the decode, and a content process could send a small PNG of huge dimensions.
        if (!(image.width * image.height <= MAX_IMAGE_PIXELS)) return { ok: false, error: IMAGE_ERRORS.too_large };
        const transferable = Components.classes["@mozilla.org/widget/transferable;1"].createInstance(Components.interfaces.nsITransferable);
        transferable.init(core.private_load_context(win));
        transferable.addDataFlavor("image/png");
        transferable.setTransferData("image/png", image);
        Services.clipboard.setData(transferable, null, Components.interfaces.nsIClipboard.kGlobalClipboard);
        return { ok: true };
      } catch (_) {
        return { ok: false, error: COPY_ERRORS.failed };
      }
    }

    // A picture of a page that runs in the parent process. Such a page also shows moz-extension: icons and remote images, and its canvas reads any of them. No taint check is needed: the page already shows the picture, and the pixels go only to the user's clipboard after a label the user typed.
    function copy_image_of(win, element) {
      try {
        if (!image_loaded(element)) return { ok: false, error: IMAGE_ERRORS.not_loaded };
        if (element.naturalWidth * element.naturalHeight > MAX_IMAGE_PIXELS) return { ok: false, error: IMAGE_ERRORS.too_large };
        const canvas = element.ownerDocument.createElementNS(HTML, "canvas");
        canvas.width = element.naturalWidth;
        canvas.height = element.naturalHeight;
        canvas.getContext("2d").drawImage(element, 0, 0);
        const url = canvas.toDataURL("image/png");
        const prefix = "data:image/png;base64,";
        return url.startsWith(prefix) ? copy_png(win, url.slice(prefix.length)) : { ok: false, error: COPY_ERRORS.failed };
      } catch (_) {
        return { ok: false, error: COPY_ERRORS.failed };
      }
    }

    // The shortest CSS selector that matches only this element in its own root. A port of src/content/lib/selector_of.ts: test/browser_module/selector_of_parity.test.ts runs both on one fixture.
    // An id or class a build tool made up would change on the next deploy, and a name that needs CSS escaping is unusable.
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

    // A password field's value is no text of the page, but its markup can carry one, so a copy of a box that holds one is refused. A template's content is no child of the template, yet the markup holds it, so the walk goes into it.
    const holds_password = (root) => root.matches?.("input[type=password]") === true || [...root.querySelectorAll("input[type=password], template")].some((inner) => inner.localName === "input" || holds_password(inner.content));

    function copy_text_of(win, element, action) {
      try {
        if (action === "copy_selector") return copy_string(win, selector_of(element));
        if (holds_password(element)) return { ok: false, error: COPY_ERRORS.password };
        return copy_string(win, action === "copy_html" ? element.outerHTML : String(element.textContent ?? "").trim());
      } catch (_) {
        return { ok: false, error: COPY_ERRORS.failed };
      }
    }

    // A new tab loads the address as a link the user opened would, with no principal of the page or of chrome behind it.
    // A copy with `keep` leaves the address to the extension, which copies it as a page's links are copied, into the clipboard and the register. Without `keep` the extension is an older one, and the module copies.
    function run_link(win, address, action, keep) {
      if (address === undefined) return { ok: false, error: "The link has no web address" };
      if (action === "yank" && keep) {
        keep(address);
        return { ok: true };
      }
      if (action === "yank") {
        core.copy_text(address, win);
        return { ok: true };
      }
      if (!LINK_ACTIONS.includes(action)) return { ok: false, error: "This hint does not run on this page" };
      const tabs = tabs_of(win);
      const user_context_id = tabs.selectedTab?.userContextId ?? 0;
      if (action === "window") {
        const open_in = win.openLinkIn ?? win.wrappedJSObject?.openLinkIn;
        if (typeof open_in !== "function") return { ok: false, error: "This window cannot open a link in a new window" };
        open_in.call(win, address, "window", { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({ userContextId: user_context_id }), userContextId: user_context_id, private: PrivateBrowsingUtils.isWindowPrivate(win) });
        return { ok: true };
      }
      const tab = tabs.addTab(address, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({ userContextId: user_context_id }), userContextId: user_context_id, relatedToCurrent: true, inBackground: action === "background" });
      if (action === "tab") tabs.selectedTab = tab;
      return { ok: true };
    }

    function clear({ session: tag }) {
      if (session?.tag === tag) end_session(false);
      return { ok: true };
    }

    // ---- The key listener of each browser window, Library and Page Info.
    // It sits on the window root, which hears a key before the window does, so the core's keys never see a session's letters.
    // The popup walk listens on the window root too, sometimes first. A session, a start and a binding's first keys hold the window's keys in the core, so the walk's j and k leave them alone.
    const watched = new Map();
    const loading = new Map();
    // Per window, the call that drops the first keys of a binding.
    const drop_prefix = new WeakMap();

    function watch(win) {
      if (watched.has(win) || !WATCHED_TYPES.has(window_type(win))) return;
      const root = win.windowRoot;
      const record = { held: [], typed: [] };
      const keydown = (event) => {
        try {
          if (grace_takes(win, event)) return;
          if (confirming?.win === win) on_confirm_key(event);
          else if (session?.win === win) on_key(event);
          else if (starting?.win === win) on_start_key(event);
          else on_free_key(win, record, event);
        } catch (error) {
          core.log_once(`a key was left alone after an error in chrome hints: ${error}`);
        }
      };
      const unload = () => unwatch(win);
      // Half a binding does not wait while the user is in another window: the walk would leave this window's keys alone meanwhile.
      const deactivate = () => {
        record.held = [];
        record.typed = [];
        core.release_keys(win, PREFIX_OWNER);
      };
      drop_prefix.set(win, deactivate);
      root.addEventListener("keydown", keydown, true);
      win.addEventListener("deactivate", deactivate);
      win.addEventListener("unload", unload, { once: true });
      watched.set(win, () => {
        root.removeEventListener("keydown", keydown, true);
        win.removeEventListener("deactivate", deactivate);
        win.removeEventListener("unload", unload);
        deactivate();
      });
    }

    function unwatch(win) {
      watched.get(win)?.();
      watched.delete(win);
    }

    // A window's type is known only once its document has loaded. A window just opened shows a finished about:blank first.
    function watch_when_loaded(win) {
      if (watched.has(win) || loading.has(win)) return;
      if (win.document?.readyState === "complete" && win.location?.href !== "about:blank") return watch(win);
      const on_load = () => {
        loading.delete(win);
        watch(win);
      };
      win.addEventListener("load", on_load, { once: true });
      loading.set(win, () => win.removeEventListener("load", on_load));
    }

    const window_watcher = {
      observe(subject, topic) {
        try {
          if (topic === "domwindowopened") watch_when_loaded(subject);
          else if (topic === "domwindowclosed") {
            loading.get(subject)?.();
            loading.delete(subject);
          }
        } catch (error) {
          core.log_once(`chrome hints skipped a window after an error: ${error}`);
        }
      },
    };

    // The pref off ends a session at once, so no layer or listener outlives the module.
    const on_pref = () => {
      if (enabled_by_pref()) return;
      grace = null;
      end_start();
      end_confirm();
      end_session(false);
    };

    function stop_all() {
      end_start();
      end_confirm();
      end_session(false);
      Services.prefs.removeObserver(ENABLED_PREF, on_pref);
      try {
        Services.ww.unregisterNotification(window_watcher);
      } catch (_) {
        // It was never registered: the start failed before it.
      }
      for (const win of [...watched.keys()]) unwatch(win);
      for (const undo_load of loading.values()) undo_load();
      loading.clear();
    }

    try {
      core.on_shut_down(stop_all);
      // A window key moves nothing while labels show: it ends the session here as every chord does. The first keys of a binding drop.
      core.on_window_key?.((win) => {
        drop_prefix.get(win)?.();
        return [confirming, session, starting].some((each) => each?.win === win);
      });
      Services.prefs.addObserver(ENABLED_PREF, on_pref);
      Services.ww.registerNotification(window_watcher);
      for (const win of Services.wm.getEnumerator(null)) watch_when_loaded(win);
    } catch (error) {
      stop_all();
      throw error;
    }

    core.register_kind("chrome_hints.collect", collect);
    core.register_kind("chrome_hints.collect_here", collect_here);
    core.register_kind("chrome_hints.draw", draw);
    core.register_kind("chrome_hints.pick", pick);
    core.register_kind("chrome_hints.clear", clear);
    core.register_kind("chrome_hints.reload", reload);
    core.register_kind("page_hints.collect", page_collect);
    core.register_kind("page_hints.start_line", start_line);
    core.share_page_hints({ handles: (browser) => page_document(browser) !== undefined || content_kind(browser) !== undefined, start: start_page, start_sidebar, start_sidebar_page, sidebar_page_keys, match_binding, start_print, start_print_page, start_urlbar, start_urlbar_page, start_place, in_place: (win) => free_place(win) !== undefined, claim_places, press, open_link, grants, press_content, open_content_link });
    core.set_hello_flag("chrome-hints", true);
    // The DevTools hints draw with these, so their label checks, layer, texts, text mode drawing and letter grace stay one code.
    core.share_hint_drawing({ MAX_TARGETS, label_rules, theme_text, make_layer, label_node, whole_draw, drawn_target, box_moved, text_of, clean_text, status_nodes, rotate_labels, start_grace, grace_takes, window_box, first_read, targets_by_id, send_targets, note_reload_key, drop_reading, reload_session, draw_swaps, show_read });
  }
})(this);
