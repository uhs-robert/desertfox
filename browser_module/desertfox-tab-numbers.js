// DesertFox browser module, the relative tab numbers: beside each tab's icon, how many steps J or K takes to reach it. See docs/design/browser_module.md.
// It runs in each browser window and never loads into the core's sandbox. It reads one flag of the extension's state as foreign input. What it draws comes from gBrowser alone, through one fixed user sheet and one attribute per tab.

(function desertfox_browser_module_tab_numbers(scope) {
  "use strict";
  if (typeof scope.gBrowser !== "object" || scope.gBrowser === null || typeof Services.desertfox_browser_module !== "object" || Services.desertfox_browser_module === null) return;
  const LOG_PREFIX = "DesertFox tab numbers: ";
  const EXTENSION_ID = "desertfox@uhs-robert";
  const STATE_KEY = "desertfox_browser_module_state";
  const PROTOCOL_VERSION = 1;
  const ENABLED_PREF = "desertfox.browser_module.enabled";
  const NUMBER_ATTRIBUTE = "desertfox-tab-number";
  // Set beside the number from 10 up, because no selector reads a value's digit count.
  const TWO_DIGITS_ATTRIBUTE = "desertfox-tab-number-two-digits";
  // Two digits are all that fits beside an icon.
  const MAX_NUMBER = 99;
  // Every event after which a tab's place, or whether J and K stop on it, can differ. TabAttrModified fires far too often and changes neither.
  const TAB_EVENTS = ["TabSelect", "TabOpen", "TabClose", "TabMove", "TabPinned", "TabUnpinned", "TabShow", "TabHide", "TabGroupCollapse", "TabGroupExpand", "TabGroupCreate", "TabGroupRemoved", "TabGrouped", "TabUngrouped", "SplitViewCreated", "SplitViewRemoved", "SSTabRestoring"];
  // The attribute sits on .tab-content because attr() reads the pseudo-element's own element. The sheet's rules, in order:
  // 1. A corner badge on a centred icon: pinned tabs and the icon-only strip. It is placed by its end, so a second digit grows away from the audio icon on the icon's end corner.
  // 2. The same badge on a horizontal tab, whose icon is at the start.
  // 3. No badge but a number before the content, in the expanded vertical strip and on a horizontal tab with no favicon (its title starts there, split view or not). With no inline inset it stands where the content starts, whatever padding Firefox or a theme gives the tab, and the negative margin puts it just before, with a gap.
  // 4. A badge again where a number before the content does not fit: on split view tabs it reaches the divider (all but the no favicon one of rule 3, which has no icon to carry a badge), and from 10 up in the expanded strip it reaches past the tab's highlight and into a theme's group line. It stands at the content start as rule 3 does, because a split tab's padding is not --tab-padding-inline.
  // Logical properties, so right to left holds too.
  const TAB_CONTENT = `.tab-content[${NUMBER_ATTRIBUTE}]`;
  const SHEET_CSS = `
${TAB_CONTENT}::before {
  content: attr(${NUMBER_ATTRIBUTE});
  position: absolute;
  z-index: 1;
  inset-block-start: 50%;
  inset-inline-end: calc(50% + 5px);
  padding-inline: 1px;
  border-radius: 3px;
  background-color: Canvas;
  color: CanvasText;
  font-size: 9px;
  font-weight: normal;
  font-variant-numeric: tabular-nums;
  line-height: 10px;
  pointer-events: none;
}
#tabbrowser-tabs[orient="horizontal"] ${TAB_CONTENT}:not([pinned])::before {
  inset-inline: calc(var(--tab-padding-inline) - 5px) auto;
}
#tabbrowser-tabs[orient="vertical"][expanded] ${TAB_CONTENT}:not([pinned])::before,
#tabbrowser-tabs[orient="horizontal"] .tabbrowser-tab:not([image], [busy]) ${TAB_CONTENT}:not([pinned])::before {
  inset-inline: auto;
  transform: translateY(-50%);
  width: 12px;
  margin-inline-start: -14px;
  padding-inline: 0;
  text-align: end;
  background-color: transparent;
  color: color-mix(in srgb, currentColor 70%, transparent);
}
#tabbrowser-tabs[orient="vertical"][expanded] tab-split-view-wrapper ${TAB_CONTENT}:not([pinned])::before,
#tabbrowser-tabs[orient="vertical"][expanded] ${TAB_CONTENT}[${TWO_DIGITS_ATTRIBUTE}]:not([pinned])::before,
#tabbrowser-tabs[orient="horizontal"] tab-split-view-wrapper .tabbrowser-tab:is([image], [busy]) ${TAB_CONTENT}:not([pinned])::before {
  inset-inline: auto;
  transform: none;
  width: auto;
  margin-inline-start: -5px;
  padding-inline: 1px;
  background-color: Canvas;
  color: CanvasText;
}
`;
  const sheet_uri = "data:text/css;charset=utf-8," + encodeURIComponent(SHEET_CSS);

  const logged = new Set();
  const log_once = (text) => {
    if (logged.has(text)) return;
    logged.add(text);
    Components.utils.reportError(LOG_PREFIX + text);
  };
  // Runs the steps last first, and each one even when another throws.
  const run_undo = (steps) => {
    for (const step of steps.splice(0).reverse()) {
      try {
        step();
      } catch (_) {
        // The window is going away.
      }
    }
  };

  // The listeners that stay for the window's life, so the numbers can come back, and what is on the strip only while they show.
  const undo = [];
  const shown_undo = [];
  let showing = false;
  let closed = false;
  let frame_pending = false;

  const set_number = (tab, number) => {
    const content = tab.querySelector(".tab-content");
    if (!content) return;
    const wanted = number > 0 && number <= MAX_NUMBER ? String(number) : null;
    if (content.getAttribute(NUMBER_ATTRIBUTE) === wanted) return;
    if (wanted === null) content.removeAttribute(NUMBER_ATTRIBUTE);
    else content.setAttribute(NUMBER_ATTRIBUTE, wanted);
    if (wanted?.length === 2) content.setAttribute(TWO_DIGITS_ATTRIBUTE, "");
    else content.removeAttribute(TWO_DIGITS_ATTRIBUTE);
  };

  // The rule of `switch_target` in src/commands/tab.ts: J and K stop on the open tabs that are shown and not in a collapsed group, and count from the current tab even when it is in one. A selected tab that is not open (Firefox View) has no place to count from.
  const draw = () => {
    const tabs = scope.gBrowser.tabs;
    const selected = scope.gBrowser.selectedTab;
    const stops = selected?.isOpen ? tabs.filter((tab) => tab === selected || (tab.isOpen && !tab.hidden && !tab.group?.collapsed)) : [];
    const place = new Map(stops.map((tab, index) => [tab, index]));
    for (const tab of tabs) set_number(tab, place.has(tab) ? Math.abs(place.get(tab) - place.get(selected)) : 0);
  };

  const render = () => {
    frame_pending = false;
    if (closed || !showing) return;
    try {
      draw();
    } catch (error) {
      log_once(`a draw failed: ${error}`);
      hide();
    }
  };
  const schedule = () => {
    if (frame_pending || closed) return;
    frame_pending = true;
    scope.requestAnimationFrame(render);
  };

  function hide() {
    showing = false;
    run_undo(shown_undo);
  }

  function show() {
    if (showing) return;
    showing = true;
    try {
      const utils = scope.windowUtils;
      utils.loadSheetUsingURIString(sheet_uri, utils.USER_SHEET);
      shown_undo.push(() => utils.removeSheetUsingURIString(sheet_uri, utils.USER_SHEET));
      shown_undo.push(() => {
        for (const tab of scope.gBrowser.tabs) set_number(tab, 0);
      });
      for (const type of TAB_EVENTS) {
        scope.gBrowser.tabContainer.addEventListener(type, schedule);
        shown_undo.push(() => scope.gBrowser.tabContainer.removeEventListener(type, schedule));
      }
      // At once, not in a frame: a window that is not shown gets no frame.
      draw();
    } catch (error) {
      hide();
      throw error;
    }
  }

  try {
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const { extensionStorageSession } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorage.sys.mjs");
    const { Management } = ChromeUtils.importESModule("resource://gre/modules/Extension.sys.mjs");
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");

    // An add-on that is shutting down can still be listed while its listeners run, so it is remembered and counts as gone.
    let stopping;
    const extension_now = () => {
      const extension = ExtensionParent.GlobalManager.getExtension(EXTENSION_ID);
      return extension === stopping ? undefined : extension;
    };

    const core_on = () => typeof Services.desertfox_browser_module === "object" && Services.desertfox_browser_module !== null;

    // The consent pref, private window access, the toolbar switch and the setting. The flag is absent while the setting is off.
    const wanted = (extension) => {
      if (!core_on() || Services.prefs.getBoolPref(ENABLED_PREF, false) !== true) return false;
      if (!extension || (PrivateBrowsingUtils.isWindowPrivate(scope) && !extension.privateBrowsingAllowed)) return false;
      const holder = extensionStorageSession.get(extension, [STATE_KEY])[STATE_KEY];
      const state = typeof holder?.deserialize === "function" ? holder.deserialize(scope, true) : holder;
      return state?.v === PROTOCOL_VERSION && state.enabled === true && state.relative_tab_numbers === true;
    };

    let listening_to;
    let stop_listening = () => undefined;
    // Everything that can turn the numbers on or off comes here: a state write, the pref, the add-on starting or stopping, the core turning itself off.
    const refresh = () => {
      if (closed) return;
      const extension = extension_now();
      if (extension !== listening_to) {
        stop_listening();
        stop_listening = extension ? extensionStorageSession.registerListener(extension, (changes) => Object.hasOwn(changes, STATE_KEY) && refresh_safely()) : () => undefined;
        listening_to = extension;
      }
      let on = false;
      try {
        on = wanted(extension);
      } catch (error) {
        log_once(`the state was not read: ${error}`);
      }
      if (on) show();
      else hide();
    };
    const refresh_safely = () => {
      try {
        refresh();
      } catch (error) {
        log_once(`the switch change failed: ${error}`);
      }
    };

    undo.push(() => hide());
    undo.push(() => stop_listening());
    // A core that turns itself off writes no state. It ends the key walks of every window on the way, which this hears.
    undo.push(Services.desertfox_browser_module.watch_pending(() => core_on() || refresh_safely()));
    Services.prefs.addObserver(ENABLED_PREF, refresh_safely);
    undo.push(() => Services.prefs.removeObserver(ENABLED_PREF, refresh_safely));
    const on_ready = (_name, extension) => extension?.id === EXTENSION_ID && refresh_safely();
    Management.on("ready", on_ready);
    undo.push(() => Management.off("ready", on_ready));
    const on_shutdown = (_name, extension) => {
      if (extension?.id !== EXTENSION_ID) return;
      stopping = extension;
      refresh_safely();
    };
    Management.on("shutdown", on_shutdown);
    undo.push(() => Management.off("shutdown", on_shutdown));
    const unload = () => {
      closed = true;
      run_undo(undo);
    };
    scope.addEventListener("unload", unload, { once: true });
    undo.push(() => scope.removeEventListener("unload", unload));
    refresh();
    Services.desertfox_browser_module.set_hello_flag("tab-numbers", true);
  } catch (error) {
    closed = true;
    run_undo(undo);
    Components.utils.reportError(`${LOG_PREFIX}did not start: ${error}`);
  }
})(this);
