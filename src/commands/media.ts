import { define } from "../shared/registry/builtin.ts";
import type { MediaStep, Ping } from "../shared/messages/tab.ts";
import { MEDIA_ACTIONS } from "../shared/media.ts";
import { MEDIA_VALUE_PATTERNS } from "../shared/media_values.ts";
import { run_media, type MediaDeps } from "../background/media_actions.ts";
import { ask_quality_in_tab } from "../background/quality_levels.ts";
import { create_tab_media } from "../background/tab_media.ts";
import { send_step_or_locked, step_target, tab_steps } from "../background/tab_steps.ts";
import { ignore_refusal } from "../shared/swallow.ts";
import { has_content_script, is_locked_page, send_to_tab, show_toast_on_tab } from "../background/browser_deps.ts";
import { browser_module_call, read_module_hello } from "../background/browser_module_call.ts";
import { has_hello_feature, media_notice_of, MEDIA_APPLY_NOT_MINE, MEDIA_MODE_ACTIONS, MODULE_MEDIA_ACTIONS, MODULE_MEDIA_VALUES, MODULE_NOTICES } from "../shared/browser_module_protocol.ts";

declare const browser: MessagingBrowser;

// The background's message listener hands each frame's mode report to this.
export const tab_media = create_tab_media({
  // Read at call time: Node tools import this module, where there is no `browser`.
  storage: { get: (keys) => browser.storage.session.get(keys), set: (items) => browser.storage.session.set(items), remove: (keys) => browser.storage.session.remove(keys) },
  // A Reader View page is no tab the extension can message, so its step goes through the module, which `send_to_tab` does.
  send_step: (tab_id, on, frame_id, from, document_id) => {
    const step = { type: "media", on, from } satisfies MediaStep;
    return send_step_or_locked(() => browser.tabs.sendMessage(tab_id, step, step_target(frame_id, document_id)), () => is_locked_page(tab_id), () => send_to_tab(tab_id, step, frame_id));
  },
  steps: tab_steps,
  frame_alive: (tab_id, frame_id) => browser.tabs.sendMessage(tab_id, { type: "ping" } satisfies Ping, { frameId: frame_id }).then(Boolean),
  set_timer: (callback, delay_ms) => setTimeout(callback, delay_ms),
  clear_timer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
});

const is_one_of = (list: readonly string[], value: string | undefined): boolean => value !== undefined && list.includes(value);

// The one-shot keys in Reader View, which only the browser module reaches, and the typed line `media` on a restricted host, where the module's keys run the mode. The PDF viewer holds no media, so it keeps the plain refusal. A number value needs a web page's media bundle.
// Only a module whose hello says `hint_media_mode` runs the mode's actions and answers for a page with no DesertFox at all.
const module_media: MediaDeps["module_media"] = async (tab_id, args, by_key) => {
  if (!is_one_of(MODULE_MEDIA_ACTIONS, args.action) || args.action === "skip") return undefined;
  const hello = await read_module_hello();
  const mode = has_hello_feature(hello, "hint_media_mode");
  if (MEDIA_MODE_ACTIONS.includes(args.action) && !mode) return undefined;
  if (args.action === "info" && !has_hello_feature(hello, "media_info")) return undefined;
  const reader = (await ignore_refusal(browser.tabs.get(tab_id)))?.url?.startsWith("about:reader?") === true && (await is_locked_page(tab_id));
  if (!reader && !(mode && !(await has_content_script(tab_id)))) return undefined;
  if (args.value !== undefined && !is_one_of(MODULE_MEDIA_VALUES, args.value)) return { text: "This media value does not run on this page", refused: true };
  const read = await browser_module_call.call("media.apply", { tab_id, action: args.action, ...(args.value !== undefined && { value: args.value }), ...(args.times !== undefined && { times: args.times }), gesture: by_key ? 1 : 0 });
  // A web page the module has no media on: the extension's own path runs, as with no module.
  if (!read.ok && read.error === MEDIA_APPLY_NOT_MINE) return undefined;
  if (!read.ok) return { text: read.error, refused: true };
  const notice = media_notice_of(read.value);
  const text = notice && MODULE_NOTICES[notice.notice].text(notice.n, notice.ns);
  if (!notice || text === undefined) return { text: "The browser module gave no media answer", refused: true };
  if (reader && args.action === "enter" && notice.notice === "media_mode_on") return { text, refused: false, enter_here: true };
  return { text, refused: MODULE_NOTICES[notice.notice].kind === "warning" };
};

const browser_media_deps: MediaDeps = {
  module_media,
  tab_media,
  // `getAllFrames` lists the `data:` and sandboxed frames that `executeScript` with `allFrames` skips, and a frame that hangs shows up in it like any other.
  list_frames: async (tab_id) => ((await browser.webNavigation.getAllFrames({ tabId: tab_id })) ?? []).map((frame) => frame.frameId),
  // Document start runs the script at once, so a frame that is still loading answers instead of holding the key until it is idle.
  inject: (tab_id, frame_id) => browser.tabs.executeScript(tab_id, { file: "media.js", frameId: frame_id, matchAboutBlank: true, runAt: "document_start" }),
  ask: (tab_id, frame_id, request) => browser.tabs.sendMessage(tab_id, request, { frameId: frame_id }),
  quality: ask_quality_in_tab,
  // Firefox 153 brought the standard API to desktop. The background page has the same engine as the pages, so it can ask for all of them. Node tools import this module too, where no HTMLVideoElement exists.
  can_picture_in_picture: () => "requestPictureInPicture" in (globalThis.HTMLVideoElement?.prototype ?? {}),
  toast: (ctx, message) => show_toast_on_tab(ctx, "media.act", message, "info"),
  scan_timeout_ms: 300,
  answer_timeout_ms: 1500,
};

define("media.act", {
  name: "media",
  label: "Control media",
  intent:
    "Control the video and audio of the page. Play or pause, change the speed, volume or position, toggle picture-in-picture, fullscreen, mute or loop, show the time, speed, quality and volume, pick the quality, or skip to the next or previous video. It acts on the video and audio that play with sound in every frame, else on all that play, else on the largest visible video. For speed, volume and seek, up and down move one step (0.05x, 5% or 5 s), reset goes back to 1x, 100% or the start, end goes to the end of the media, percent goes to the count as a percent of the media (50% is the middle), a signed number moves by it and a bare number sets it. Fullscreen shows the video with its site controls, and needs a key press in the page. Speed stays within 0.25x to 4x, volume within 0 to 100 and seek within the media: a value outside is set to the nearest end. Without a value it shows the current one. Quality takes max, min, auto (the site decides), a height such as 1080 or 1080p, or up or down one level, and without a value it lists the levels of the video with the active one marked. It drives the site player, which only YouTube and players that expose an hls.js instance as html5player.hlsobj offer, and refuses elsewhere. Skip takes next or previous (next by default) and needs a site player that offers it, which YouTube does. A count prefix repeats an up or down step. Captions toggles the default subtitle track of the video, else the first, or the site player's captions on YouTube, and refuses with none. Frame takes up or down, pauses and moves one frame (a thirtieth of a second) per count, and the frame rate is a guess. Enter starts the media mode on the page's main video, with no fullscreen, and refuses when the page has no video.",
  params: [
    // A strict string, not an enum: the line reads a required strict string from the first bare word and leaves `value` the subject, so `media speed 1.5` parses.
    { name: "action", type: "string", values: MEDIA_ACTIONS, strict: true },
    {
      name: "value",
      type: "string",
      main: true,
      pattern_arms: Object.entries(MEDIA_VALUE_PATTERNS).map(([action, pattern]) => ({ pattern, when: { action: [action] } })),
      when: { action: Object.keys(MEDIA_VALUE_PATTERNS) },
    },
    // Up and down repeat per count. A percent seek has no default, so it needs its count.
    { name: "times", type: "int", min: 1, default: [{ value: 1, when: { value: ["up", "down"] } }], when: { value: ["up", "down", "percent"] }, description: "Steps to move, or the percent to go to." },
  ],
  count: { param: "times" },
  modes: ["normal", "media", "item"],
  needs: ["content"],
  bridge: true,
  runs_in: "background",
  run: (ctx, args) => run_media(browser_media_deps, ctx, args),
});
