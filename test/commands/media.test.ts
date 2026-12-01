import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { apply_count } from "../../src/background/count.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import type { BoundInvocation } from "../../src/shared/invocation.ts";
import { check_args, parse_command_line } from "../../src/shared/registry/index.ts";
import { registry } from "../../src/shared/registry/builtin.ts";

const media = registry.get("media.act")!;
const lookup = { find: (word: string) => registry.find(word) };

function typed(text: string) {
  const parsed = parse_command_line(lookup, text);
  if (parsed.kind !== "invocation") return { ok: false as const, error: parsed.kind === "error" ? parsed.error : parsed.usage };
  return check_args(media, parsed.invocation.args);
}

test("the line reads an action word and then a value, as the A prompt leaves them", () => {
  assert.deepEqual(typed("media speed 1.5"), { ok: true, args: { action: "speed", value: "1.5" } });
  assert.deepEqual(typed("media speed up"), { ok: true, args: { action: "speed", value: "up", times: 1 } });
  assert.deepEqual(typed("media volume 60"), { ok: true, args: { action: "volume", value: "60" } });
  assert.deepEqual(typed("media seek +10"), { ok: true, args: { action: "seek", value: "+10" } });
  assert.deepEqual(typed("media seek -10"), { ok: true, args: { action: "seek", value: "-10" } });
  assert.deepEqual(typed("media speed"), { ok: true, args: { action: "speed" } });
  assert.deepEqual(typed("media pip"), { ok: true, args: { action: "pip" } });
});

test("the schema refuses a value an action cannot take, an unknown action and a bad value", () => {
  assert.equal(typed("media pip 3").ok, false);
  assert.equal(typed("media play_pause up").ok, false);
  assert.match((typed("media rewind") as { error: string }).error, /action expects one of play_pause, speed, volume, seek, pip, fullscreen, mute, loop, info, quality, skip/);
  assert.match((typed("media speed fast") as { error: string }).error, /value expects text matching/);
  assert.equal((typed("media") as { missing_param?: string }).missing_param, "action");
});

test("a count multiplies an up or down step and is refused on every other key of the group", () => {
  const counted = (args: Record<string, unknown>) => check_args(media, apply_count(media, { id: "media.act", args, count: 3 }).args);
  assert.deepEqual(counted({ action: "speed", value: "up" }), { ok: true, args: { action: "speed", value: "up", times: 3 } });
  assert.deepEqual(counted({ action: "seek", value: "down" }), { ok: true, args: { action: "seek", value: "down", times: 3 } });
  for (const args of [{ action: "play_pause" }, { action: "speed", value: "reset" }, { action: "pip" }, { action: "volume", value: "60" }]) {
    assert.equal(counted(args).ok, false, JSON.stringify(args));
  }
});

test("every key of the a group passes the schema, and A opens the line on the media command", () => {
  const group = Object.entries(DEFAULT_KEYMAP.normal ?? {}).filter(([key]) => /^a.$/.test(key));
  assert.deepEqual(group.map(([key]) => key).sort(), ["aa", "aF", "aP", "ah", "al", "a0", "a$", "a%", "aH", "aL", "aj", "ak", "a<", "a>", "a=", "ac", "a,", "a.", "am", "ap", "aq", "ar", "ai"].sort());
  for (const [key, binding] of group) {
    const step = binding as BoundInvocation;
    // A percent seek takes its count from the key, so the schema needs one here.
    const counted = step.args?.["value"] === "percent" ? { ...step.args, times: 50 } : step.args;
    assert.equal(check_args(registry.get(step.id)!, counted).ok, true, key);
  }
  assert.deepEqual(DEFAULT_KEYMAP.normal?.A, { id: "cmdline.open", args: { text: "media " }, label: "Media command" });
  assert.equal(DEFAULT_KEYMAP.group_names?.a, "Media");
});

test("seek end and percent pass the schema, percent reads the count, and the new actions take no value", () => {
  assert.deepEqual(typed("media seek end"), { ok: true, args: { action: "seek", value: "end" } });
  assert.deepEqual(typed("media --times=40 seek percent"), { ok: true, args: { action: "seek", value: "percent", times: 40 } });
  const counted = check_args(media, apply_count(media, { id: "media.act", args: { action: "seek", value: "percent" }, count: 50 }).args);
  assert.deepEqual(counted, { ok: true, args: { action: "seek", value: "percent", times: 50 } });
  for (const action of ["fullscreen", "mute", "loop", "info"]) {
    assert.deepEqual(typed(`media ${action}`), { ok: true, args: { action } });
    assert.equal(typed(`media ${action} up`).ok, false, action);
  }
  assert.deepEqual(DEFAULT_KEYMAP.normal?.aF, { id: "media.act", args: { action: "fullscreen" }, label: "Toggle fullscreen" });
});

test("the schema refuses what each action cannot take: a percent seek with no count, speed end and volume percent", () => {
  assert.equal((typed("media seek percent") as { missing_param?: string }).missing_param, "times");
  assert.equal(typed("media speed end").ok, false);
  assert.equal(typed("media speed percent").ok, false);
  assert.equal(typed("media volume end").ok, false);
  assert.equal(typed("media volume percent").ok, false);
  assert.equal(typed("media seek max").ok, false);
  assert.equal(typed("media seek 30").ok, true);
  assert.equal(typed("media seek reset").ok, true);
  assert.equal(typed("media seek +30").ok, true);
  assert.equal(typed("media volume reset").ok, true);
  assert.equal(typed("media speed up").ok, true);
});

test("quality takes max, min, auto, a height, up and down, and skip takes next and previous", () => {
  assert.deepEqual(typed("media quality"), { ok: true, args: { action: "quality" } });
  for (const word of ["max", "min", "auto", "1080", "1080p", "480p"]) assert.deepEqual(typed(`media quality ${word}`), { ok: true, args: { action: "quality", value: word } }, word);
  assert.deepEqual(typed("media quality up"), { ok: true, args: { action: "quality", value: "up", times: 1 } });
  assert.deepEqual(typed("media quality down"), { ok: true, args: { action: "quality", value: "down", times: 1 } });
  for (const word of ["high", "1080x", "p", "reset", "end", "next"]) assert.equal(typed(`media quality ${word}`).ok, false, word);
  assert.deepEqual(typed("media skip"), { ok: true, args: { action: "skip" } });
  assert.deepEqual(typed("media skip next"), { ok: true, args: { action: "skip", value: "next" } });
  assert.deepEqual(typed("media skip previous"), { ok: true, args: { action: "skip", value: "previous" } });
  for (const word of ["up", "1080", "max"]) assert.equal(typed(`media skip ${word}`).ok, false, word);
  const counted = check_args(media, apply_count(media, { id: "media.act", args: { action: "quality", value: "down" }, count: 2 }).args);
  assert.deepEqual(counted, { ok: true, args: { action: "quality", value: "down", times: 2 } });
});

// Media mode's own keys that are not media controls: the mode's exits and key list, and Space, which holds the group after `a`.
const MODE_ONLY_KEYS = ["<Escape>", "<C-[>", "?", "<A-?>", "<Space>"];

test("every media control of the mode has its a twin in normal mode, and the other way round", () => {
  const controls = Object.entries(DEFAULT_KEYMAP.media ?? {}).filter(([key]) => !MODE_ONLY_KEYS.includes(key));
  assert.ok(controls.length >= 20);
  for (const [key, binding] of controls) assert.deepEqual(DEFAULT_KEYMAP.normal?.[`a${key}`], binding, `a${key}`);
  const twins = Object.keys(DEFAULT_KEYMAP.normal ?? {}).filter((key) => /^a.$/.test(key) && key !== "aa");
  assert.deepEqual(twins.sort(), controls.map(([key]) => `a${key}`).sort());
});

test("p plays or pauses and P toggles picture-in-picture in media mode, as ap and aP do", () => {
  assert.deepEqual(DEFAULT_KEYMAP.media?.p, { id: "media.act", args: { action: "play_pause" }, label: "Play or pause" });
  assert.deepEqual(DEFAULT_KEYMAP.media?.P, { id: "media.act", args: { action: "pip" }, label: "Toggle picture-in-picture" });
  assert.deepEqual(DEFAULT_KEYMAP.media?.["<Space>"], DEFAULT_KEYMAP.media?.p);
});
