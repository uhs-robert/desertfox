// The messages between the background and the `media` bundle, and the step rules of the `media` command. The background injects the bundle into each frame itself, so these never pass through the content script.

export const MEDIA_ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen", "mute", "loop", "info", "quality", "skip", "captions", "frame", "enter"] as const;
export type MediaAction = (typeof MEDIA_ACTIONS)[number];

// `snap` puts a step from an off-grid value on the step grid first, so a rate a site set (1.33) reaches 1x again. Volume is in percent here and 0 to 1 on the element. Seek has no fixed maximum: the media duration is its end.
export type LevelRule = { step: number; min: number; max: number; reset: number; snap?: true };
export const SPEED_RULE: LevelRule = { step: 0.05, min: 0.25, max: 4, reset: 1, snap: true };
export const VOLUME_RULE: LevelRule = { step: 5, min: 0, max: 100, reset: 100 };
// No API gives the frame rate, so a frame is a thirtieth of a second.
export const FRAME_RULE: LevelRule = { step: 1 / 30, min: 0, max: Infinity, reset: 0 };
export const SEEK_RULE: LevelRule = { step: 5, min: 0, max: Infinity, reset: 0 };

// Size beats playing: a video that plays (or has sound) only wins when its area is at least this part of the largest visible video's, so a small ad that plays does not outrank the main video that waits to start.
export const PLAYING_MIN_SHARE = 0.25;

export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const [hours, minutes, rest] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60];
  const two = (part: number) => String(part).padStart(2, "0");
  return hours > 0 ? `${hours}:${two(minutes)}:${two(rest)}` : `${minutes}:${two(rest)}`;
}

// `audible` acts on every element that plays with sound in the frame, `playing` on every element that plays. `largest` acts on the one largest visible video, else the first media element. `pinned` acts on the video that `;M` pinned in the frame.
export type MediaTarget = "audible" | "playing" | "largest" | "pinned";

export type MediaRequest =
  | { type: "media_scan" }
  | { type: "media_apply"; target: MediaTarget; action: MediaAction; value: string | undefined; times: number };

// One frame's media. The areas are in CSS pixels inside the frame's own viewport, videos only.
export type MediaScan = { count: number; has_video: boolean; playing: number; audible: number; playing_audio: number; audible_audio: number; video_area: number; playing_video_area: number; audible_video_area: number; pip_open: boolean; fullscreen_open: boolean; pinned: boolean };

// The first acted-on element after the change. `duration` is null for a live stream.
// `captions` is `none` when the media has no subtitle or caption track.
export type MediaState = { captions: "none" | "on" | "off"; rate: number; volume: number; muted: boolean; position: number; duration: number | null; paused: boolean; pip: boolean; loop: boolean; fullscreen: boolean };

// `error_name` is the DOMException name of a refused play() or picture-in-picture request.
export type MediaResult = { acted: number; state?: MediaState; error_name?: string; error_message?: string };
