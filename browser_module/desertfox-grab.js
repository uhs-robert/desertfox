// Generated from browser_module/sources/grab.js by tools/build_browser_module.ts (just browser-module). Do not edit: change the source and build again.
"use strict";
(() => {
  // browser_module/sources/frame_timers.js
  var { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");

  // frame_script:browser_module/sources/grab_frame.js
  var grab_frame_default = '"use strict";\n(() => {\n  // browser_module/sources/frame_timers.js\n  var { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");\n\n  // src/shared/grab_steps.ts\n  var MIN_GRAB_STEP_PX = 3;\n  var MAX_GRAB_STEP_PX = 192;\n  var GRAB_STEPS_PX = [3, 6, 12, 24, 48, 96, 192];\n\n  // src/content/grab/drag.ts\n  var DRIVE_STEPS = 8;\n  var STEP_PAUSE_MS = 30;\n  var MOUSE_POINTER_ID = 0;\n  var UNIT = { left: { x: -1, y: 0 }, down: { x: 0, y: 1 }, up: { x: 0, y: -1 }, right: { x: 1, y: 0 } };\n  function center_of(element) {\n    const box = element.getBoundingClientRect();\n    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };\n  }\n  function press_point(element) {\n    const thumb = element.querySelector(\'[role="slider"]\');\n    if (thumb) return center_of(thumb);\n    const middle = center_of(element);\n    const now = parseFloat(element.getAttribute("aria-valuenow") ?? "");\n    if (Number.isNaN(now)) return middle;\n    const min = parseFloat(element.getAttribute("aria-valuemin") ?? "0");\n    const max = parseFloat(element.getAttribute("aria-valuemax") ?? "100");\n    if (!(max > min)) return middle;\n    const fraction = Math.min(1, Math.max(0, (now - min) / (max - min)));\n    const box = element.getBoundingClientRect();\n    const role = element.getAttribute("role");\n    const vertical = (element.getAttribute("aria-orientation") ?? (role === "scrollbar" ? "vertical" : "horizontal")) === "vertical";\n    const inside = (offset, size) => Math.max(0, Math.min(offset, size - 1));\n    if (!vertical) return { x: box.left + inside(fraction * box.width, box.width), y: middle.y };\n    return { x: middle.x, y: box.top + inside((role === "slider" ? 1 - fraction : fraction) * box.height, box.height) };\n  }\n  var pointer_held = (element, start, step) => ({ route: "pointer", source: element, start, at: start, step });\n  var under = (doc, point) => doc.elementFromPoint(point.x, point.y) ?? doc.body;\n  var view_of = (element) => element.ownerDocument.defaultView;\n  var fire = (target, event) => {\n    try {\n      return target.dispatchEvent(event);\n    } catch {\n      return true;\n    }\n  };\n  function route_of(element, by_default = true) {\n    const draggable = element.closest(by_default ? \'[draggable="true"],a[href]:not([draggable="false"]),img:not([draggable="false"])\' : \'[draggable="true"]\');\n    if (draggable) return { route: "html5", source: draggable };\n    const is_range = element.localName === "input" && element.type === "range";\n    return { route: is_range ? "range" : "pointer", source: element };\n  }\n  var init_at = (point) => ({ bubbles: true, cancelable: true, composed: true, clientX: point.x, clientY: point.y });\n  function drag_event(held, type, point, related = null) {\n    return new (view_of(held.source)).DragEvent(type, { ...init_at(point), dataTransfer: held.data, relatedTarget: related });\n  }\n  function send_pointer(held, phase, target, point) {\n    const init = { ...init_at(point), button: phase === "move" ? -1 : 0, buttons: phase === "up" ? 0 : 1 };\n    const view = view_of(held.source);\n    const kept = fire(target, new view.PointerEvent(`pointer${phase}`, { ...init, pointerId: MOUSE_POINTER_ID, pointerType: "mouse", isPrimary: true }));\n    if (phase === "down" && !kept) held.no_mouse = true;\n    if (!held.no_mouse && !fire(target, new view.MouseEvent(`mouse${phase}`, init)) && phase === "down") held.cancelled_down = true;\n  }\n  function press(element, step) {\n    const start = press_point(element);\n    const held = pointer_held(element, start, step);\n    if (route_of(element).route === "range") {\n      held.route = "range";\n      held.start_value = element.value;\n      return held;\n    }\n    send_pointer(held, "down", element, start);\n    const { route, source } = route_of(element, !held.no_mouse && !held.cancelled_down);\n    if (route !== "html5") return held;\n    Object.assign(held, { route, source, data: Object.assign(new (view_of(source)).DataTransfer(), { effectAllowed: "uninitialized" }) });\n    if (fire(source, drag_event(held, "dragstart", start))) return held;\n    send_pointer(held, "up", element, start);\n  }\n  function write_range(held, value) {\n    const input = held.source;\n    if (input.value === value) return;\n    input.value = value;\n    fire(input, new (view_of(input)).Event("input", { bubbles: true }));\n  }\n  function range_to_point(held, point) {\n    const input = held.source;\n    const box = input.getBoundingClientRect();\n    const fraction = Math.min(1, Math.max(0, (point.x - box.left) / box.width));\n    const min = Number(input.min || 0);\n    const max = Number(input.max || 100);\n    write_range(held, String(min + fraction * (max - min)));\n  }\n  function hover(held, target, point) {\n    if (held.over !== target) {\n      if (held.over) fire(held.over, drag_event(held, "dragleave", point, target));\n      fire(target, drag_event(held, "dragenter", point, held.over ?? null));\n      held.over = target;\n    }\n    const data = held.data;\n    data.dropEffect = "move";\n    held.droppable = !fire(target, drag_event(held, "dragover", point)) && data.dropEffect !== "none";\n    if (!held.droppable) data.dropEffect = "none";\n  }\n  function move_to(held, point) {\n    held.at = point;\n    if (held.route === "range") return range_to_point(held, point);\n    const target = under(held.source.ownerDocument, point);\n    if (held.route === "html5") hover(held, target, point);\n    else send_pointer(held, "move", target, point);\n  }\n  function scale_step(held, factor) {\n    if (held.route === "range") return void 0;\n    held.step = Math.min(MAX_GRAB_STEP_PX, Math.max(MIN_GRAB_STEP_PX, held.step * factor));\n    return held.step;\n  }\n  function nudge(held, direction) {\n    if (held.route !== "range") return move_to(held, { x: held.at.x + UNIT[direction].x * held.step, y: held.at.y + UNIT[direction].y * held.step });\n    const input = held.source;\n    const before = input.value;\n    const sign = direction === "up" || direction === "right" ? 1 : -1;\n    try {\n      input.stepUp(sign);\n    } catch {\n      input.value = String(+before + sign * (Number(input.max || 100) - Number(input.min || 0)) / 100);\n    }\n    if (input.value !== before) fire(input, new (view_of(input)).Event("input", { bubbles: true }));\n  }\n  function release(held) {\n    if (held.ended) return;\n    held.ended = true;\n    if (held.route === "range") {\n      if (held.source.value !== held.start_value) fire(held.source, new (view_of(held.source)).Event("change", { bubbles: true }));\n    } else if (held.route === "pointer") send_pointer(held, "up", under(held.source.ownerDocument, held.at), held.at);\n    else {\n      if (held.over && held.droppable) fire(held.over, drag_event(held, "drop", held.at)) && (held.data.dropEffect = "none");\n      else if (held.over) fire(held.over, drag_event(held, "dragleave", held.at));\n      fire(held.source, drag_event(held, "dragend", held.at));\n    }\n  }\n  function abort(held) {\n    if (held.ended) return;\n    if (held.route === "range") {\n      write_range(held, held.start_value);\n      return release(held);\n    }\n    if (held.route === "html5") {\n      held.ended = true;\n      held.data.dropEffect = "none";\n      if (held.over) fire(held.over, drag_event(held, "dragleave", held.at));\n      fire(held.source, drag_event(held, "dragend", held.at));\n      return;\n    }\n    release(held);\n  }\n  var pause = (ms) => new Promise((done) => setTimeout(done, ms));\n  async function drive(held, to, steps = DRIVE_STEPS, pause_ms = STEP_PAUSE_MS, settle_ms = 0) {\n    const from = held.at;\n    try {\n      for (let step = 1; step <= steps; step++) {\n        await pause(pause_ms);\n        if (held.ended) return;\n        move_to(held, { x: from.x + (to.x - from.x) * step / steps, y: from.y + (to.y - from.y) * step / steps });\n      }\n      await pause(pause_ms);\n    } finally {\n      release(held);\n    }\n    await pause(settle_ms);\n  }\n\n  // browser_module/sources/grab_drag.js\n  var STEP_PX = 24;\n  async function drag(source, target) {\n    if (source.ownerDocument !== target.ownerDocument) return false;\n    const held = press(source, STEP_PX);\n    if (!held) return false;\n    await drive(held, center_of(target));\n    return held.route !== "html5" || held.data?.dropEffect !== "none";\n  }\n\n  // src/shared/layers.ts\n  var BROWSER_MAX_Z_INDEX = 2147483647;\n  var WHICH_KEY_LAYER = BROWSER_MAX_Z_INDEX - 1;\n  var LAYERS = {\n    hints: BROWSER_MAX_Z_INDEX - 4,\n    mode_badge: BROWSER_MAX_Z_INDEX - 3,\n    toast: BROWSER_MAX_Z_INDEX - 2,\n    which_key: WHICH_KEY_LAYER,\n    command_line: BROWSER_MAX_Z_INDEX\n  };\n\n  // src/shared/swallow.ts\n  function warn_and_go(label, fallback) {\n    return (error) => (console.warn(`desertfox: ${label}`, error), fallback);\n  }\n\n  // src/content/lib/drop_targets.ts\n  var MARKERS = "[ondrop], [ondragover], [dropzone], [aria-dropeffect]:not([aria-dropeffect=none]), [data-rbd-droppable-id], [data-rfd-droppable-id], .ui-droppable, .ui-sortable";\n  var POINTER_WIDGETS = "input[type=range], [role=slider], [role=scrollbar], [role=separator]";\n  var SHARED_ATTRIBUTES = ["data-testid", "role", "aria-roledescription", "draggable"];\n  var MIN_DROP_TARGETS = 2;\n  var keeps_narrowing = (target_count) => target_count >= MIN_DROP_TARGETS;\n  var up_of = (element) => element.parentElement ?? element.parentNode?.host ?? null;\n  var has_box = (element) => {\n    const box = element.getBoundingClientRect();\n    return box.width > 0 && box.height > 0;\n  };\n  function is_kin(source, other) {\n    if (other === source || other.localName !== source.localName) return false;\n    if (Array.from(source.classList).some((name) => other.classList.contains(name))) return true;\n    return SHARED_ATTRIBUTES.some((name) => source.hasAttribute(name) && source.getAttribute(name) === other.getAttribute(name));\n  }\n  function drop_targets_of(source) {\n    try {\n      return read_targets(source);\n    } catch (error) {\n      return warn_and_go("drop_targets")(error);\n    }\n  }\n  var escaped_tag = (element) => element.localName.replace(/[^\\w-]/g, "\\\\$&");\n  function read_targets(source) {\n    if (source.matches(POINTER_WIDGETS)) return void 0;\n    const root = source.getRootNode();\n    const kin = Array.from(root.querySelectorAll(escaped_tag(source))).filter((other) => is_kin(source, other));\n    if (kin.length === 0) return void 0;\n    const targets = new Set(kin);\n    for (const card of [source, ...kin]) {\n      const parent = up_of(card);\n      if (parent) targets.add(parent);\n    }\n    for (let step = source; step; step = up_of(step)) {\n      for (const peer of Array.from(step.parentNode?.children ?? [])) if (peer !== step && has_box(peer)) targets.add(peer);\n    }\n    for (const marked of Array.from(root.querySelectorAll(MARKERS))) targets.add(marked);\n    targets.delete(source);\n    targets.delete(source.ownerDocument.documentElement);\n    targets.delete(source.ownerDocument.body);\n    return targets;\n  }\n\n  // src/content/lib/actions.ts\n  var MAX_INLINE_ADDRESS = 8 * 1024;\n\n  // src/content/lib/candidates.ts\n  var TEXT_FIELDS = \'input:not([type=hidden]):not([disabled]), textarea:not([disabled]), select:not([disabled]), [contenteditable=""], [contenteditable="true"]\';\n  var LINKS = "a[href]";\n  var BUTTONS = ["button", \'[role="button"]\', ...["button", "submit", "reset", "image"].map((type) => `input[type="${type}"]`)].map((selector) => `${selector}:not([disabled])`).join(", ");\n  var CLICKABLE_BY_ACTION = `${LINKS}, button:not([disabled]), summary, [onclick], [role=button], [role=link], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=tab], [role=checkbox], [role=switch], [role=option], [role=radio], label[for], ${TEXT_FIELDS}`;\n  var CLICKABLE = `${CLICKABLE_BY_ACTION}, [tabindex]:not([tabindex="-1"])`;\n  var ROVING_ITEM = `${["button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "checkbox", "switch", "radio"].map((role) => `[tabindex="-1"][role=${role}]`).join(", ")}`;\n  var ROVING_GROUP = \'[tabindex="0"] ~ [tabindex="-1"], [tabindex="-1"]:has(~ [tabindex="0"])\';\n  var MENU_ITEM = `${ROVING_ITEM}, ${ROVING_GROUP}, :is([role=menu], [role=menubar], menu) [tabindex="-1"]:not(:is([role=menu], [role=menubar], [role=none], [role=presentation], [role=separator], [role=group]))`;\n  var ALL = `${CLICKABLE}, h1, h2, h3, h4, h5, h6, p, li, img, td, th, pre, code, blockquote`;\n  var KEEPS_ONE_CHILD = `a, button, label, ${CLICKABLE_BY_ACTION}`;\n  var PAGE_ROOTS = /* @__PURE__ */ new Set(["html", "body"]);\n  var SWIPEABLE = ".swiper, .splide, .embla, .glide, .slick-list, .flickity-viewport";\n  var DRAGGABLE = [\n    \'[draggable="true"]\',\n    "input[type=range]",\n    "[role=slider]",\n    "[role=scrollbar]",\n    "[role=separator][aria-valuenow]",\n    "[role=separator][tabindex]",\n    "[aria-grabbed]",\n    \'[aria-roledescription~="sortable" i]\',\n    \'[aria-roledescription~="draggable" i]\',\n    ".sortable-handle, .ui-sortable-handle, .ui-draggable, .drag-handle, .resize-handle, .gutter",\n    "[data-rbd-drag-handle-draggable-id], [data-rfd-drag-handle-draggable-id], [data-dnd-draggable]"\n  ].join(", ");\n  var DRAG_CURSORS = /* @__PURE__ */ new Set(["grab", "grabbing", "move", ...["ew", "ns", "col", "row", "nwse", "nesw", "n", "s", "e", "w", "ne", "nw", "se", "sw"].map((direction) => `${direction}-resize`)]);\n  var is_draggable = (element, swipe = false) => {\n    if (PAGE_ROOTS.has(element.localName)) return false;\n    if (element.matches(swipe ? `${DRAGGABLE}, ${SWIPEABLE}` : DRAGGABLE)) return true;\n    const style_of = (target) => window_of(target).getComputedStyle(target);\n    const style = style_of(element);\n    if (style.touchAction === "none" || swipe && (style.scrollSnapType !== "none" || style.touchAction.includes("pan-x") !== style.touchAction.includes("pan-y"))) return true;\n    if (!DRAG_CURSORS.has(style.cursor)) return false;\n    const parent = element.parentElement;\n    return parent === null || style_of(parent).cursor !== style.cursor;\n  };\n  var window_of = (element) => element.ownerDocument.defaultView ?? window;\n\n  // src/shared/default_settings.ts\n  var DEFAULT_GRAB_STEP_PX = 3;\n\n  // browser_module/sources/grab_frame.js\n  var MESSAGE_PREFIX = "desertfox-browser-module:grab-";\n  var START_MS = 2e3;\n  var DIRECTIONS = ["left", "down", "up", "right"];\n  var END_EVENTS = ["pagehide", "visibilitychange", "focusin"];\n  var TEXT_INPUT = /^(?!button$|checkbox$|radio$|submit$|reset$|image$|file$|range$|color$|hidden$)/;\n  var is_field = (node) => !!node?.localName && (node.isContentEditable || node.localName === "textarea" || node.localName === "select" || node.localName === "input" && TEXT_INPUT.test(node.type || "text"));\n  function drop_targets(source) {\n    const found = drop_targets_of(source);\n    return found && keeps_narrowing(found.size) ? [...found] : void 0;\n  }\n  var inner_of = (win) => win?.windowGlobalChild?.innerWindowId;\n  var moving;\n  var still_holds = (held_move) => inner_of(content) === held_move.inner && content.location.href === held_move.url && held_move.held.source.isConnected;\n  function end_move(how) {\n    const ended = moving;\n    if (!ended) return;\n    moving = void 0;\n    clearTimeout(ended.timer);\n    for (const type of END_EVENTS) removeEventListener(type, on_end_event, true);\n    let dropped = false;\n    try {\n      if (how === "drop" && still_holds(ended)) {\n        release(ended.held);\n        dropped = true;\n      } else abort(ended.held);\n    } catch (_) {\n    }\n    sendAsyncMessage(MESSAGE_PREFIX + "ended", { inner: ended.inner, dropped });\n  }\n  function ends_move(event) {\n    if (event.type === "focusin") return is_field(event.composedTarget ?? event.target);\n    if (event.type === "pagehide") return event.target === content?.document;\n    return content?.document?.visibilityState !== "visible";\n  }\n  function on_end_event(event) {\n    if (ends_move(event)) end_move("cancel");\n  }\n  function hold(element) {\n    end_move("cancel");\n    if (element?.ownerDocument !== content?.document) return false;\n    const held = press(element, DEFAULT_GRAB_STEP_PX);\n    if (!held) return false;\n    moving = { held, inner: inner_of(content), url: content.location.href, started: false, timer: setTimeout(() => end_move("cancel"), START_MS) };\n    for (const type of END_EVENTS) addEventListener(type, on_end_event, true);\n    return true;\n  }\n  addMessageListener(MESSAGE_PREFIX + "op", ({ data }) => {\n    const held_move = moving;\n    if (!held_move || typeof data !== "object" || data === null || data.inner !== held_move.inner) return;\n    if (data.op === "cancel" || !still_holds(held_move)) return end_move("cancel");\n    if (data.op === "start" && !held_move.started) {\n      clearTimeout(held_move.timer);\n      held_move.started = true;\n      if (GRAB_STEPS_PX.includes(data.step)) held_move.held.step = data.step;\n      return;\n    }\n    if (!held_move.started) return;\n    if (data.op === "move" && DIRECTIONS.includes(data.direction)) nudge(held_move.held, data.direction);\n    else if (data.op === "finer" || data.op === "coarser") sendAsyncMessage(MESSAGE_PREFIX + "stepped", { inner: held_move.inner, step: scale_step(held_move.held, data.op === "finer" ? 0.5 : 2) ?? null });\n    else if (data.op === "drop") end_move("drop");\n  });\n  var this_tab = typeof docShell === "undefined" ? void 0 : docShell?.messageManager;\n  if (this_tab) (globalThis.desertfox_grab_routes ??= /* @__PURE__ */ new WeakMap()).set(this_tab, Object.freeze({ draggable: (element) => is_draggable(element), drop_targets, drag, hold }));\n})();\n';

  // src/shared/grab_steps.ts
  var MIN_GRAB_STEP_PX = 3;
  var MAX_GRAB_STEP_PX = 192;
  var GRAB_STEPS_PX = [3, 6, 12, 24, 48, 96, 192];

  // src/content/grab/drag.ts
  var DRIVE_STEPS = 8;
  var STEP_PAUSE_MS = 30;
  var MOUSE_POINTER_ID = 0;
  var UNIT = { left: { x: -1, y: 0 }, down: { x: 0, y: 1 }, up: { x: 0, y: -1 }, right: { x: 1, y: 0 } };
  function center_of(element) {
    const box = element.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }
  function press_point(element) {
    const thumb = element.querySelector('[role="slider"]');
    if (thumb) return center_of(thumb);
    const middle = center_of(element);
    const now = parseFloat(element.getAttribute("aria-valuenow") ?? "");
    if (Number.isNaN(now)) return middle;
    const min = parseFloat(element.getAttribute("aria-valuemin") ?? "0");
    const max = parseFloat(element.getAttribute("aria-valuemax") ?? "100");
    if (!(max > min)) return middle;
    const fraction = Math.min(1, Math.max(0, (now - min) / (max - min)));
    const box = element.getBoundingClientRect();
    const role = element.getAttribute("role");
    const vertical = (element.getAttribute("aria-orientation") ?? (role === "scrollbar" ? "vertical" : "horizontal")) === "vertical";
    const inside = (offset, size) => Math.max(0, Math.min(offset, size - 1));
    if (!vertical) return { x: box.left + inside(fraction * box.width, box.width), y: middle.y };
    return { x: middle.x, y: box.top + inside((role === "slider" ? 1 - fraction : fraction) * box.height, box.height) };
  }
  var pointer_held = (element, start, step) => ({ route: "pointer", source: element, start, at: start, step });
  var under = (doc, point) => doc.elementFromPoint(point.x, point.y) ?? doc.body;
  var view_of = (element) => element.ownerDocument.defaultView;
  var fire = (target, event) => {
    try {
      return target.dispatchEvent(event);
    } catch {
      return true;
    }
  };
  function route_of(element, by_default = true) {
    const draggable = element.closest(by_default ? '[draggable="true"],a[href]:not([draggable="false"]),img:not([draggable="false"])' : '[draggable="true"]');
    if (draggable) return { route: "html5", source: draggable };
    const is_range = element.localName === "input" && element.type === "range";
    return { route: is_range ? "range" : "pointer", source: element };
  }
  var init_at = (point) => ({ bubbles: true, cancelable: true, composed: true, clientX: point.x, clientY: point.y });
  function drag_event(held, type, point, related = null) {
    return new (view_of(held.source)).DragEvent(type, { ...init_at(point), dataTransfer: held.data, relatedTarget: related });
  }
  function send_pointer(held, phase, target, point) {
    const init = { ...init_at(point), button: phase === "move" ? -1 : 0, buttons: phase === "up" ? 0 : 1 };
    const view = view_of(held.source);
    const kept = fire(target, new view.PointerEvent(`pointer${phase}`, { ...init, pointerId: MOUSE_POINTER_ID, pointerType: "mouse", isPrimary: true }));
    if (phase === "down" && !kept) held.no_mouse = true;
    if (!held.no_mouse && !fire(target, new view.MouseEvent(`mouse${phase}`, init)) && phase === "down") held.cancelled_down = true;
  }
  function press(element, step) {
    const start = press_point(element);
    const held = pointer_held(element, start, step);
    if (route_of(element).route === "range") {
      held.route = "range";
      held.start_value = element.value;
      return held;
    }
    send_pointer(held, "down", element, start);
    const { route, source } = route_of(element, !held.no_mouse && !held.cancelled_down);
    if (route !== "html5") return held;
    Object.assign(held, { route, source, data: Object.assign(new (view_of(source)).DataTransfer(), { effectAllowed: "uninitialized" }) });
    if (fire(source, drag_event(held, "dragstart", start))) return held;
    send_pointer(held, "up", element, start);
  }
  function write_range(held, value) {
    const input = held.source;
    if (input.value === value) return;
    input.value = value;
    fire(input, new (view_of(input)).Event("input", { bubbles: true }));
  }
  function range_to_point(held, point) {
    const input = held.source;
    const box = input.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (point.x - box.left) / box.width));
    const min = Number(input.min || 0);
    const max = Number(input.max || 100);
    write_range(held, String(min + fraction * (max - min)));
  }
  function hover(held, target, point) {
    if (held.over !== target) {
      if (held.over) fire(held.over, drag_event(held, "dragleave", point, target));
      fire(target, drag_event(held, "dragenter", point, held.over ?? null));
      held.over = target;
    }
    const data = held.data;
    data.dropEffect = "move";
    held.droppable = !fire(target, drag_event(held, "dragover", point)) && data.dropEffect !== "none";
    if (!held.droppable) data.dropEffect = "none";
  }
  function move_to(held, point) {
    held.at = point;
    if (held.route === "range") return range_to_point(held, point);
    const target = under(held.source.ownerDocument, point);
    if (held.route === "html5") hover(held, target, point);
    else send_pointer(held, "move", target, point);
  }
  function scale_step(held, factor) {
    if (held.route === "range") return void 0;
    held.step = Math.min(MAX_GRAB_STEP_PX, Math.max(MIN_GRAB_STEP_PX, held.step * factor));
    return held.step;
  }
  function nudge(held, direction) {
    if (held.route !== "range") return move_to(held, { x: held.at.x + UNIT[direction].x * held.step, y: held.at.y + UNIT[direction].y * held.step });
    const input = held.source;
    const before = input.value;
    const sign = direction === "up" || direction === "right" ? 1 : -1;
    try {
      input.stepUp(sign);
    } catch {
      input.value = String(+before + sign * (Number(input.max || 100) - Number(input.min || 0)) / 100);
    }
    if (input.value !== before) fire(input, new (view_of(input)).Event("input", { bubbles: true }));
  }
  function release(held) {
    if (held.ended) return;
    held.ended = true;
    if (held.route === "range") {
      if (held.source.value !== held.start_value) fire(held.source, new (view_of(held.source)).Event("change", { bubbles: true }));
    } else if (held.route === "pointer") send_pointer(held, "up", under(held.source.ownerDocument, held.at), held.at);
    else {
      if (held.over && held.droppable) fire(held.over, drag_event(held, "drop", held.at)) && (held.data.dropEffect = "none");
      else if (held.over) fire(held.over, drag_event(held, "dragleave", held.at));
      fire(held.source, drag_event(held, "dragend", held.at));
    }
  }
  function abort(held) {
    if (held.ended) return;
    if (held.route === "range") {
      write_range(held, held.start_value);
      return release(held);
    }
    if (held.route === "html5") {
      held.ended = true;
      held.data.dropEffect = "none";
      if (held.over) fire(held.over, drag_event(held, "dragleave", held.at));
      fire(held.source, drag_event(held, "dragend", held.at));
      return;
    }
    release(held);
  }
  var pause = (ms) => new Promise((done) => setTimeout(done, ms));
  async function drive(held, to, steps = DRIVE_STEPS, pause_ms = STEP_PAUSE_MS, settle_ms = 0) {
    const from = held.at;
    try {
      for (let step = 1; step <= steps; step++) {
        await pause(pause_ms);
        if (held.ended) return;
        move_to(held, { x: from.x + (to.x - from.x) * step / steps, y: from.y + (to.y - from.y) * step / steps });
      }
      await pause(pause_ms);
    } finally {
      release(held);
    }
    await pause(settle_ms);
  }

  // browser_module/sources/grab_drag.js
  var STEP_PX = 24;
  async function drag(source, target) {
    if (source.ownerDocument !== target.ownerDocument) return false;
    const held = press(source, STEP_PX);
    if (!held) return false;
    await drive(held, center_of(target));
    return held.route !== "html5" || held.data?.dropEffect !== "none";
  }

  // src/shared/default_settings.ts
  var DEFAULT_GRAB_STEP_PX = 3;

  // browser_module/sources/grab.js
  var scope = globalThis;
  var core = Services.desertfox_browser_module;
  if (typeof core === "object" && core !== null) {
    if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
      try {
        core.adopt(Components.stack.filename.split(" -> ").pop());
      } catch (error) {
        Components.utils.reportError(`DesertFox browser module: the grab feature failed to load: ${error}`);
      }
    } else if (typeof core.add_frame_script_text !== "function" || typeof core.share_grab !== "function") {
      core.log_once("the core cannot lend a grab or load a frame script text, so the grab feature stays off");
    } else {
      try {
        define(core);
      } catch (error) {
        core.log_once(`the grab feature is off for this session: ${error}`);
      }
    }
  }
  function define(core2) {
    const MESSAGE_PREFIX = "desertfox-browser-module:grab-";
    const MODE_OWNER = "grab";
    const MODE_ATTRIBUTE = "desertfox-module-grab";
    const STATE_KEY = "desertfox_browser_module_state";
    const GRAB_KEY_OPS = ["left", "down", "up", "right", "finer", "coarser", "drop", "cancel", "which_key"];
    const MAX_GRAB_KEY_ROWS = 32;
    const FIXED_KEYS = /* @__PURE__ */ new Map([["h", "left"], ["j", "down"], ["k", "up"], ["l", "right"], ["[", "finer"], ["]", "coarser"], ["<Enter>", "drop"], ["<C-[>", "cancel"]]);
    const DIRECTIONS = ["left", "down", "up", "right"];
    const FIELD_FOCUSED = "A text field has the focus";
    const KEY_TOKEN = /^[^\s\p{Cc}\p{Cf}]{1,24}$/u;
    const REFUSED = "The page refused the drag";
    const PAGE_CHANGED = "The page changed";
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    let start_step = DEFAULT_GRAB_STEP_PX;
    let key_ops = FIXED_KEYS;
    function key_ops_of(value) {
      if (!Array.isArray(value) || value.length > MAX_GRAB_KEY_ROWS) return FIXED_KEYS;
      const table = /* @__PURE__ */ new Map();
      for (const row of value) {
        if (!is_record(row) || typeof row.key !== "string" || !KEY_TOKEN.test(row.key) || row.key === "<Escape>" || typeof row.op !== "string" || table.has(row.key)) return FIXED_KEYS;
        if (GRAB_KEY_OPS.includes(row.op)) table.set(row.key, row.op);
      }
      return table;
    }
    const modes = /* @__PURE__ */ new Map();
    const drops = /* @__PURE__ */ new WeakMap();
    function tell(win, tab, notice, n) {
      let tab_id;
      try {
        if (win.gBrowser.selectedTab !== tab) return;
        tab_id = ExtensionParent.apiManager.global.tabTracker.getId(tab);
      } catch (_) {
        return;
      }
      if (!core2.may_act(win)) return;
      const sent = core2.send("notice.show", { tab_id, notice, ...n !== void 0 && { n } });
      if (!sent.ok) core2.log_once(`a grab notice was not sent: ${sent.problem}`);
    }
    const op = (record, fields) => record.browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + "op", { inner: record.inner, ...fields });
    const holds_here = (record) => record.win.gBrowser?.selectedBrowser === record.browser && record.browser.innerWindowID === record.inner && record.held.source.isConnected && record.held.source.ownerDocument === record.doc;
    function leave(win, how = "cancel") {
      const record = modes.get(win);
      if (!record) return;
      modes.delete(win);
      core2.leave_mode?.(win, MODE_OWNER);
      for (const undo of record.undo.splice(0)) {
        try {
          undo();
        } catch (error) {
          core2.log_once(`a grab mode listener was not removed: ${error}`);
        }
      }
      try {
        record.browser.removeAttribute(MODE_ATTRIBUTE);
        if (record.held) end_local(record, how);
        else if (how !== "ended") {
          if (how === "drop") drops.set(record.browser, { win, tab: record.tab, inner: record.inner });
          op(record, { op: how === "drop" ? "drop" : "cancel" });
        }
      } catch (error) {
        core2.log_once(`the grab mode did not end cleanly: ${error}`);
      }
    }
    function end_local(record, how) {
      if (how === "drop" && holds_here(record)) {
        release(record.held);
        return tell(record.win, record.tab, "grab_dropped");
      }
      if (how === "drop") core2.log_once("a grab was put back: the page changed");
      abort(record.held);
    }
    const leave_all = () => {
      for (const win of [...modes.keys()]) leave(win);
    };
    function listen(record, target, type, listener) {
      target.addEventListener(type, listener);
      record.undo.push(() => target.removeEventListener(type, listener));
    }
    const LOCATION_CHANGE_SAME_DOCUMENT = 1;
    function start_mode(win, browser, fields) {
      leave(win);
      const record = { win, browser, tab: win.gBrowser.selectedTab, inner: browser.innerWindowID, undo: [], ...fields };
      modes.set(win, record);
      core2.enter_mode?.(win, MODE_OWNER, () => leave(win));
      const end = () => leave(win);
      listen(record, win, "unload", end);
      listen(record, win.gBrowser.tabContainer, "TabSelect", () => {
        if (win.gBrowser.selectedTab !== record.tab) end();
      });
      const progress = {
        onLocationChange(changed, _progress, _request, _location, flags) {
          if (changed === browser && (flags & LOCATION_CHANGE_SAME_DOCUMENT) === 0) end();
        }
      };
      if (typeof win.gBrowser.addTabsProgressListener === "function") {
        win.gBrowser.addTabsProgressListener(progress);
        record.undo.push(() => win.gBrowser.removeTabsProgressListener(progress));
      }
      if (record.doc)
        listen(record, record.doc, "focusin", (event) => {
          if (core2.is_field?.(event.composedTarget ?? event.target) === true) end();
        });
      browser.setAttribute(MODE_ATTRIBUTE, String(record.inner));
      tell(win, record.tab, "grab_keys");
      return record;
    }
    const may_hold = (win, browser) => core2.may_act(win) && win.gBrowser?.selectedBrowser === browser;
    const field_focused = (win) => core2.is_field?.(core2.focused_element?.(win)) === true || core2.ime_in_field?.(win) === true;
    function hold(win, browser, element) {
      if (!may_hold(win, browser)) return { ok: false, error: PAGE_CHANGED };
      if (field_focused(win)) return { ok: false, error: FIELD_FOCUSED };
      const held = press(element, start_step);
      if (!held) return { ok: false, error: REFUSED };
      start_mode(win, browser, { held, doc: element.ownerDocument });
      return { ok: true };
    }
    function hold_remote(win, browser, inner) {
      if (!may_hold(win, browser) || browser.innerWindowID !== inner) {
        browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + "op", { inner, op: "cancel" });
        return { ok: false, error: PAGE_CHANGED };
      }
      if (field_focused(win)) {
        browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + "op", { inner, op: "cancel" });
        return { ok: false, error: FIELD_FOCUSED };
      }
      op(start_mode(win, browser, {}), { op: "start", step: start_step });
      return { ok: true };
    }
    const show_step = (record, px) => px === void 0 ? tell(record.win, record.tab, "grab_step_range") : tell(record.win, record.tab, "grab_step", px);
    function move(win, record, direction) {
      if (!record.held) return op(record, { op: "move", direction });
      if (!holds_here(record)) return leave(win);
      nudge(record.held, direction);
    }
    function step(win, record, finer) {
      if (!record.held) return op(record, { op: finer ? "finer" : "coarser" });
      if (!holds_here(record)) return leave(win);
      show_step(record, scale_step(record.held, finer ? 0.5 : 2));
    }
    function claim_key({ window: win, browser, token }) {
      const record = modes.get(win);
      if (!record || record.browser !== browser) return false;
      if (browser.innerWindowID !== record.inner || record.tab.closing) {
        leave(win);
        return false;
      }
      const key_op = token === "<Escape>" ? "cancel" : key_ops.get(token);
      if (key_op === "cancel") leave(win);
      else if (key_op === "drop") leave(win, "drop");
      else if (DIRECTIONS.includes(key_op)) move(win, record, key_op);
      else if (key_op === "finer" || key_op === "coarser") step(win, record, key_op === "finer");
      else if (key_op === "which_key") return core2.show_root_list?.(win, "keymap:grab") === true ? true : "page";
      else return "page";
      return true;
    }
    const stepped_listener = ({ target, data }) => {
      for (const record of modes.values()) {
        if (record.held || record.browser !== target || !is_record(data) || data.inner !== record.inner) continue;
        if (data.step === null) show_step(record, void 0);
        else if (GRAB_STEPS_PX.includes(data.step)) show_step(record, data.step);
      }
    };
    const ended_listener = ({ target, data }) => {
      if (!is_record(data)) return;
      const dropping = drops.get(target);
      if (dropping && dropping.inner === data.inner) {
        drops.delete(target);
        if (data.dropped === true) tell(dropping.win, dropping.tab, "grab_dropped");
      }
      for (const [win, record] of modes) if (!record.held && record.browser === target && data.inner === record.inner) leave(win, "ended");
    };
    core2.share_grab({ drag, hold, hold_remote });
    core2.add_frame_script_text(grab_frame_default);
    core2.set_hello_flag("hint_grab", true);
    if (typeof core2.claim_mode_keys !== "function" || typeof core2.enter_mode !== "function" || typeof core2.watch_session !== "function") return;
    core2.claim_mode_keys(claim_key, { remote: true });
    core2.watch_session([STATE_KEY], (_key, state) => {
      start_step = GRAB_STEPS_PX.includes(state?.grab_step_px) ? state.grab_step_px : DEFAULT_GRAB_STEP_PX;
      key_ops = key_ops_of(state?.grab_keys);
      if (state?.enabled !== true) leave_all();
    });
    core2.on_hello?.(leave_all);
    Services.mm.addMessageListener(MESSAGE_PREFIX + "stepped", stepped_listener);
    Services.mm.addMessageListener(MESSAGE_PREFIX + "ended", ended_listener);
    core2.on_shut_down(() => {
      leave_all();
      Services.mm.removeMessageListener(MESSAGE_PREFIX + "stepped", stepped_listener);
      Services.mm.removeMessageListener(MESSAGE_PREFIX + "ended", ended_listener);
    });
    core2.set_hello_flag("hint_grab_move", true);
  }
})();
