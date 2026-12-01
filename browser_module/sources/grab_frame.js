// The grab feature's frame script, in each tab's process. tools/build_browser_module.ts bundles it with the web grab's drag, source test and drop target guess into text that browser_module/sources/grab.js loads.
// It lends four functions to the content hints frame script (desertfox-content-hints.js), which holds the hint session and its elements. The frame scripts of every tab of one process share one global, which a page reaches none of, so the lent routes are filed there under the tab's own message manager and each tab reads only its own.
// `hold` is the pick of `;Gg`: it presses the element and keeps the drag here, for the grab mode in chrome to move, drop or put back with its `op` messages. Only chrome's message manager sends those, and only for the user's own keys.

import { abort, nudge, press, release, scale_step } from "../../src/content/grab/drag.ts";
import { drag } from "./grab_drag.js";
import { is_draggable } from "../../src/content/lib/candidates.ts";
import { drop_targets_of, keeps_narrowing } from "../../src/content/lib/drop_targets.ts";
import { DEFAULT_GRAB_STEP_PX } from "../../src/shared/default_settings.ts";
import { GRAB_STEPS_PX } from "../../src/shared/grab_steps.ts";

const MESSAGE_PREFIX = "desertfox-browser-module:grab-";
// The wait for chrome to start the mode after the press. A pick whose answer never reaches chrome then still lets the element go.
const START_MS = 2000;
const DIRECTIONS = ["left", "down", "up", "right"];
const END_EVENTS = ["pagehide", "visibilitychange", "focusin"];
// The core's text field rule, as media_frame.js holds it.
const TEXT_INPUT = /^(?!button$|checkbox$|radio$|submit$|reset$|image$|file$|range$|color$|hidden$)/;
const is_field = (node) => !!node?.localName && (node.isContentEditable || node.localName === "textarea" || node.localName === "select" || (node.localName === "input" && TEXT_INPUT.test(node.type || "text")));

// The drop targets of the web's target pass, or undefined when they are too few to narrow, and the caller labels every element.
function drop_targets(source) {
  const found = drop_targets_of(source);
  return found && keeps_narrowing(found.size) ? [...found] : undefined;
}

const inner_of = (win) => win?.windowGlobalChild?.innerWindowId;
// The drag of the grab mode: { held, inner, url, started, timer }, or undefined.
let moving;

// Still the element the hint labelled, on the same page.
const still_holds = (held_move) => inner_of(content) === held_move.inner && content.location.href === held_move.url && held_move.held.source.isConnected;

// Every way out comes here. Only a drop on the same page releases the drag where it is. Every other end puts it back, as the web's Escape does. Chrome hears whether it dropped.
function end_move(how) {
  const ended = moving;
  if (!ended) return;
  moving = undefined;
  clearTimeout(ended.timer);
  for (const type of END_EVENTS) removeEventListener(type, on_end_event, true);
  let dropped = false;
  try {
    if (how === "drop" && still_holds(ended)) {
      release(ended.held);
      dropped = true;
    } else abort(ended.held);
  } catch (_) {
    // A page that went away takes its events with it.
  }
  sendAsyncMessage(MESSAGE_PREFIX + "ended", { inner: ended.inner, dropped });
}

// The page went away or hid, or a text field took the focus, which would type the mode's keys: the core gives a mode none while a field holds the focus.
function ends_move(event) {
  // A field in a shadow root reaches this listener as its host.
  if (event.type === "focusin") return is_field(event.composedTarget ?? event.target);
  if (event.type === "pagehide") return event.target === content?.document;
  return content?.document?.visibilityState !== "visible";
}

function on_end_event(event) {
  if (ends_move(event)) end_move("cancel");
}

function hold(element) {
  end_move("cancel");
  if (element?.ownerDocument !== content?.document) return false;
  const held = press(element, DEFAULT_GRAB_STEP_PX);
  if (!held) return false;
  moving = { held, inner: inner_of(content), url: content.location.href, started: false, timer: setTimeout(() => end_move("cancel"), START_MS) };
  for (const type of END_EVENTS) addEventListener(type, on_end_event, true);
  return true;
}

addMessageListener(MESSAGE_PREFIX + "op", ({ data }) => {
  const held_move = moving;
  if (!held_move || typeof data !== "object" || data === null || data.inner !== held_move.inner) return;
  if (data.op === "cancel" || !still_holds(held_move)) return end_move("cancel");
  if (data.op === "start" && !held_move.started) {
    clearTimeout(held_move.timer);
    held_move.started = true;
    if (GRAB_STEPS_PX.includes(data.step)) held_move.held.step = data.step;
    return;
  }
  if (!held_move.started) return;
  if (data.op === "move" && DIRECTIONS.includes(data.direction)) nudge(held_move.held, data.direction);
  else if (data.op === "finer" || data.op === "coarser") sendAsyncMessage(MESSAGE_PREFIX + "stepped", { inner: held_move.inner, step: scale_step(held_move.held, data.op === "finer" ? 0.5 : 2) ?? null });
  else if (data.op === "drop") end_move("drop");
});

// A tab that loads this script again files fresh routes under the same key. A tab with no docShell or no message manager files none, so a pick there fails closed. That includes parent-process tabs such as about:support, where chrome side hints serve the page and nothing reads these routes. Only privileged code reaches the global, which a page cannot.
const this_tab = typeof docShell === "undefined" ? undefined : docShell?.messageManager;
if (this_tab) (globalThis.desertfox_grab_routes ??= new WeakMap()).set(this_tab, Object.freeze({ draggable: (element) => is_draggable(element), drop_targets, drag, hold }));
