// Vim mode in a search box of Firefox's history or bookmarks sidebar. The browser module sends the keys with the box's text, and the session runs here on a mirror of the box. Design: `docs/design/keys.md`, "Vim mode", the bullets on the search boxes.
// Nothing stays in memory between two requests: each one reads the session from `storage.session` and writes it back before it answers, so a restart of the background between any two keys loses nothing.

import { MAX_VIM_FIELD_NOTE_CHARS, MAX_VIM_FIELD_TEXT, vim_field_request_of } from "../shared/browser_module_protocol.ts";
import type { ModuleArgs, VimFieldAnswer, VimFieldMode, VimFieldPlace, VimFieldRequest } from "../shared/browser_module_protocol.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import { VIM_FIELD_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { create_matcher } from "../shared/keys/index.ts";
import type { CompiledKeymap } from "../shared/prefix_tree.ts";
import { best_effort } from "../shared/swallow.ts";
import type { Register, RegisterWrite } from "../shared/vim_edit/index.ts";
import type { Exec, TextBox } from "../shared/vim_session/direct_adapter.ts";
import { create_key_loop } from "../shared/vim_session/key_loop.ts";
import type { SavedHistory, SavedSession } from "../shared/vim_session/session.ts";
import { yank_message } from "../shared/vim_session/yank_message.ts";
import type { RegisterStore } from "./register_store.ts";
import { create_write_queue } from "./store_turns.ts";

export type { VimFieldRequest, VimFieldAnswer } from "../shared/browser_module_protocol.ts";

// One step of the mirror's own undo: the text at `at` that the step replaced and the text it put there.
type UndoStep = { at: number; removed: string; inserted: string };
type MirrorState = { text: string; start: number; end: number; backward: boolean; undo: UndoStep[]; redo: UndoStep[] };

// The shape of one window's session in `storage.session`, where a list holds one entry per window. `v` changes with any change of the shape, and a record of another `v` counts as none.
export type VimFieldRecord = {
  v: number;
  session: number;
  seq: number;
  answer: string;
  place: VimFieldPlace;
  window_id: number;
  is_private: boolean;
  touched_at: number;
  box: MirrorState;
  typed_keys: string[];
  // The keys before a hold Space that keeps the matcher in a group, as `g` in `g<Space>`.
  held_keys: string[];
  session_state: SavedSession;
};

export type VimFieldDeps = {
  session: () => Pick<typeof browser.storage.session, "get" | "set" | "remove">;
  keymap: () => Promise<CompiledKeymap | undefined>;
  registers: Pick<RegisterStore, "read" | "yank">;
  // The window of the tab the module names, and whether it is private. Rejects for a tab that is gone.
  tab_window: (tab_id: number) => Promise<{ window_id: number; is_private: boolean }>;
  now: () => number;
};

// Version 4 keeps the undo history as places with their texts, where it was two lists of groups. An older record is dropped and not converted: it lives until Firefox closes at the most, and the box keeps its text.
const RECORD_VERSION = 4;
// A session with no request for this long is dropped. The next key starts fresh from the box's text.
export const VIM_FIELD_IDLE_MS = 10 * 60 * 1000;
// A Replace run is one command with a step per character, so the steps are bounded by the box's longest text (1000 characters) and the record's size, not by the places of the session's history.
const MAX_UNDO_STEPS = 1000;
// A record over this drops its undo history before it is written.
const MAX_RECORD_CHARS = 128 * 1024;
const MAX_REQUESTS_PER_SECOND = 40;
const MAX_PENDING_KEYS = 8;
// A turn of the queue that has not settled by then fails, so a stalled storage call holds neither the guard nor the clean-ups behind it for good.
export const VIM_FIELD_TURN_MS = 5000;
const PARTS: Record<string, VimFieldMode> = { visual: "vim_visual", visual_line: "vim_visual_line", replace: "vim_replace" };

const is_int = (value: unknown): value is number => Number.isSafeInteger(value);
const is_text_list = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");
const is_step = (step: unknown): step is UndoStep => is_int((step as UndoStep | null)?.at) && typeof (step as UndoStep).removed === "string" && typeof (step as UndoStep).inserted === "string";
// A walk takes the counts of a way as steps, so one that no session can have written is no count. A Replace run adds a step per key to its count, with no limit of its own.
const MAX_WAY_COUNT = 100_000;
const is_way = (way: unknown): boolean => Array.isArray(way) && way.length === 6 && way.every((count) => is_int(count) && count >= 0 && count <= MAX_WAY_COUNT);
const is_place = (place: unknown): boolean => Array.isArray(place) && typeof place[0] === "string" && is_way(place[1]);
const is_mark = (text: unknown): boolean => text === undefined || typeof text === "string";
const is_history = (history: Partial<SavedHistory> | undefined): boolean => history === undefined || (Array.isArray(history?.places) && history.places.every(is_place) && is_int(history.at) && history.at in history.places && is_mark(history.floor) && is_mark(history.barred));

// The session's state comes back into the engine, so a record of any other shape counts as none and never reaches it.
function is_saved_session(saved: unknown): saved is SavedSession {
  const value = saved as Partial<SavedSession> | null;
  const state = value?.state;
  return (
    typeof state === "object" &&
    state !== null &&
    typeof state.mode === "string" &&
    typeof state.registers === "object" &&
    is_text_list(state.parse?.keys) &&
    is_text_list(state.parse.typed) &&
    is_int(value!.ends?.anchor) &&
    is_int(value!.ends.caret) &&
    is_history(value!.history) &&
    typeof value!.run_open === "boolean" &&
    typeof value!.mouse_selected === "boolean"
  );
}

function is_mirror(box: unknown): box is MirrorState {
  const value = box as Partial<MirrorState> | null;
  return typeof value?.text === "string" && is_int(value.start) && is_int(value.end) && 0 <= value.start && value.start <= value.end && value.end <= value.text.length && typeof value.backward === "boolean" && Array.isArray(value.undo) && value.undo.every(is_step) && Array.isArray(value.redo) && value.redo.every(is_step);
}

// What an ended session leaves: its number and no text. A request of that session that comes after its end, or of an older one, is refused instead of storing the box's text again.
// It keeps the window, the privacy and the time of the record it replaced, so the clean-ups drop it by the same rules. An end that found no record knows no window.
type EndedSession = { v: number; session: number; ended: true; window_id?: number; is_private: boolean; touched_at: number };
const is_ended_session = (stored: unknown): stored is EndedSession => {
  const value = stored as Partial<EndedSession> | null;
  return value?.v === RECORD_VERSION && is_int(value.session) && value.ended === true && (value.window_id === undefined || is_int(value.window_id)) && typeof value.is_private === "boolean" && is_int(value.touched_at);
};

type Entry = VimFieldRecord | EndedSession;
const is_entry = (stored: unknown): stored is Entry => is_vim_field_record(stored) || is_ended_session(stored);

export function is_vim_field_record(stored: unknown): stored is VimFieldRecord {
  const value = stored as Partial<VimFieldRecord> | null;
  return (
    value?.v === RECORD_VERSION &&
    is_int(value.session) &&
    is_int(value.seq) &&
    typeof value.answer === "string" &&
    (value.place === "history" || value.place === "bookmarks") &&
    is_int(value.window_id) &&
    typeof value.is_private === "boolean" &&
    is_int(value.touched_at) &&
    is_mirror(value.box) &&
    is_text_list(value.typed_keys) &&
    is_text_list(value.held_keys) &&
    is_saved_session(value.session_state)
  );
}

// The one span where two texts differ, as one edit of the first.
function net_edit(before: string, after: string): [number, number, string] | undefined {
  if (before === after) return undefined;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let tail = 0;
  while (tail < before.length - start && tail < after.length - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return [start, before.length - tail, after.slice(start, after.length - tail)];
}

// The box as the session sees it: a one-line input that keeps its own undo steps, as Firefox keeps them for the real box. Edits land here, and the answer carries their net result to the module.
function create_mirror(saved: MirrorState, max_length: number) {
  let { text, undo, redo } = saved;
  const box: TextBox = {
    localName: "input",
    readOnly: false,
    maxLength: max_length,
    selectionStart: saved.start,
    selectionEnd: saved.end,
    selectionDirection: saved.backward ? "backward" : "forward",
    get value() {
      return text;
    },
    setSelectionRange(start, end, direction) {
      box.selectionStart = Math.min(start, text.length);
      box.selectionEnd = Math.min(Math.max(start, end), text.length);
      box.selectionDirection = direction ?? "forward";
    },
  };
  const replace = ({ at, removed, inserted }: UndoStep): void => {
    text = text.slice(0, at) + inserted + text.slice(at + removed.length);
  };
  const push = (step: UndoStep): void => {
    undo = [...undo.slice(1 - MAX_UNDO_STEPS), step];
    redo = [];
  };
  // An undo puts back what a step removed, and a redo does the step again. Firefox selects the text that either puts there.
  const walk = (from: UndoStep[], to: UndoStep[], again: boolean): boolean => {
    const step = from.pop();
    if (!step) return false;
    const [removed, inserted] = again ? [step.removed, step.inserted] : [step.inserted, step.removed];
    replace({ at: step.at, removed, inserted });
    to.push(step);
    box.setSelectionRange(step.at, step.at + inserted.length);
    return true;
  };
  const exec: Exec = (command, insert = "") => {
    if (command === "undo" || command === "redo") return command === "undo" ? walk(undo, redo, false) : walk(redo, undo, true);
    let [start, end] = [box.selectionStart!, box.selectionEnd!];
    if (start === end && command === "delete") start = Math.max(0, start - 1);
    const step = { at: start, removed: text.slice(start, end), inserted: command === "insertText" ? insert : "" };
    replace(step);
    push(step);
    box.setSelectionRange(start + step.inserted.length, start + step.inserted.length);
    return true;
  };
  return {
    box,
    exec,
    // Text the user typed in the box: an undo step of its own, as typing is in Firefox.
    typed: (next: string): void => {
      const edit = net_edit(text, next);
      if (edit) push({ at: edit[0], removed: text.slice(edit[0], edit[1]), inserted: edit[2] });
      text = next;
    },
    // Text that changed some other way (a paste, the box's own undo, a page script). Its undo steps no longer fit, so they go, as a write to `value` clears them.
    changed: (next: string): void => {
      if (next !== text) [text, undo, redo] = [next, [], []];
    },
    select: (start: number, end: number, backward: boolean): void => box.setSelectionRange(start, end, backward ? "backward" : "forward"),
    save: (): MirrorState => ({ text, start: box.selectionStart!, end: box.selectionEnd!, backward: box.selectionDirection === "backward", undo, redo }),
  };
}

// A register that a put can read: a macro or an empty text puts nothing.
const as_put_register = (value: unknown): Register | undefined => (value && !Array.isArray(value) && ((value as Register).text !== "" || (value as Register).linewise) ? (value as Register) : undefined);

type Turn = { over: boolean };

export function create_vim_field(deps: VimFieldDeps) {
  const queue = create_write_queue();
  const in_turn = <Result>(job: (turn: Turn) => Promise<Result>): Promise<Result> =>
    queue(() => {
      const turn: Turn = { over: false };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          turn.over = true;
          reject(new RuntimeRefusal("The vim session's storage did not answer"));
        }, VIM_FIELD_TURN_MS);
      });
      return Promise.race([job(turn), deadline]).finally(() => clearTimeout(timer));
    });
  // Only to refuse a request that overlaps another or comes too fast. Neither is state of a session.
  let running = false;
  let recent: number[] = [];

  // The stored list, one entry per window, and the mark of an ended session whose window no entry named. A single stored entry reads as a list of one.
  const read_stored = async (): Promise<unknown[]> => {
    const stored: unknown = (await deps.session().get(VIM_FIELD_STORAGE_KEY))[VIM_FIELD_STORAGE_KEY];
    return stored === undefined ? [] : Array.isArray(stored) ? stored : [stored];
  };
  // A turn past its deadline writes nothing: a later turn may already have written the list.
  const write_entries = async (turn: Turn, entries: Entry[]): Promise<void> => {
    if (turn.over) return;
    await (entries.length > 0 ? deps.session().set({ [VIM_FIELD_STORAGE_KEY]: entries }) : deps.session().remove(VIM_FIELD_STORAGE_KEY));
  };

  // Removes each record or mark of an ended session that `goes` names. A broken entry goes at once, as it can hold search text that no check would ever reach. True when text went, so the caller scrubs the message list too.
  const drop_when = (goes: (entry: Entry) => boolean | Promise<boolean>): Promise<boolean> =>
    in_turn(async (turn) => {
      const stored = await read_stored();
      const kept: Entry[] = [];
      for (const item of stored) if (is_entry(item) && !(await goes(item))) kept.push(item);
      if (kept.length === stored.length) return false;
      await write_entries(turn, kept);
      return stored.some((item) => !is_ended_session(item) && !kept.includes(item as Entry));
    });

  // Which stored record the request goes on from. A lower `seq` or session is a request the module gave up on, so it is refused, never run.
  function resume_point(record: VimFieldRecord | EndedSession | undefined, request: VimFieldRequest): VimFieldRecord | "repeat" | undefined {
    if (!record || record.session < request.session) return undefined;
    if ("ended" in record) throw new RuntimeRefusal("This vim session has ended");
    if (record.session > request.session || request.seq < record.seq) throw new RuntimeRefusal("This vim request is older than the session");
    if (request.seq === record.seq) return "repeat";
    return request.seq === record.seq + 1 ? record : undefined;
  }

  async function run(request: VimFieldRequest, turn: Turn): Promise<string> {
    // An entry that fails its check counts as none, and this request's write drops it.
    const entries = (await read_stored()).filter(is_entry);
    const { window_id, is_private } = await deps.tab_window(request.tab_id).catch(() => {
      throw new RuntimeRefusal("The tab of the search box is gone");
    });
    // Each window has its own entry, so a session that starts in one window never replaces or refuses that of another. The module ends a session when its box loses the focus, also to another window.
    const record = entries.find((entry) => "ended" in entry && entry.session === request.session) ?? entries.find((entry) => entry.window_id === window_id);
    const from = resume_point(record, request);
    if (from === "repeat") return (record as VimFieldRecord).answer;
    const keymap = await deps.keymap();
    if (!keymap) throw new RuntimeRefusal("The keymap is not ready");

    const mirror = create_mirror(from?.box ?? { text: request.text, start: request.start, end: request.end, backward: request.backward === 1, undo: [], redo: [] }, request.max_length < 0 ? MAX_VIM_FIELD_TEXT : Math.min(request.max_length, MAX_VIM_FIELD_TEXT));
    const last_selection = `${mirror.box.selectionStart} ${mirror.box.selectionEnd}`;
    if (request.op === "back") mirror.typed(request.text);
    else mirror.changed(request.text);
    mirror.select(request.start, request.end, request.backward === 1);

    // The keys of a half-typed binding go to a fresh matcher. They only lead to a pending state, so nothing runs twice. Under a keymap where they no longer do, they are dropped.
    const matcher = create_matcher(keymap);
    // A hold reopens with its Space, and the keys typed in it follow without the group's own keys, which the matcher counts in both.
    let [typed_keys, held_keys] = [from?.typed_keys ?? [], from?.held_keys ?? []];
    const replayed = held_keys.length ? [...held_keys, "<Space>", ...typed_keys.slice(held_keys.length)] : typed_keys;
    if (!replayed.every((key) => matcher.feed("vim", key).kind_ === "pending")) {
      matcher.reset();
      [typed_keys, held_keys] = [[], []];
    }

    const origin = { is_private, from_addon: false };
    let writing: Promise<unknown> = Promise.resolve();
    let ended = false;
    // The last refusal of the batch, such as "Nothing to undo", which the module shows.
    let note: string | undefined;
    const loop = create_key_loop<TextBox>(
      {
        matcher,
        focused_: () => mirror.box,
        as_box_: () => mirror.box,
        is_secret_: () => false,
        show_toast_: (message) => void (note = message.replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, MAX_VIM_FIELD_NOTE_CHARS) || undefined),
        // `normal` comes when the session gives up after an error, and the box then types.
        set_mode_: (mode) => void (ended ||= mode === "normal"),
        set_part_: () => {},
        // A put in the same request as its yank reads what the yank wrote.
        read_register_: async (name) => {
          await writing;
          const register = as_put_register(await deps.registers.read(name, is_private));
          // The module refuses a control character in an answer, so a put leaves it out, as it leaves out a line break.
          return register && { ...register, text: register.text.replace(/[^\P{Cc}\t\r\n]/gu, "") };
        },
        write_registers_: (wrote: readonly RegisterWrite[]) => {
          const message = yank_message(wrote);
          if (message) writing = best_effort(deps.registers.yank(message.name, { text: message.text, linewise: message.linewise === true }, origin, true));
        },
        exec: mirror.exec,
      },
      from && { typed_keys, held_keys, session: from.session_state },
    );
    const { session } = loop;
    if (!from) session.start();
    // A selection that the last answer did not leave is the user's mouse, which starts visual mode, as in a page field.
    if (from && request.op === "keys" && `${request.start} ${request.end}` !== last_selection) session.mouse_up_();

    const in_insert = () => session.save().insert !== undefined;
    let used = 0;
    if (request.op === "back") session.start(true);
    else
      for (const token of request.keys.split(" ").filter(Boolean)) {
        const answer = loop.press(token);
        // A key that vim mode leaves to Firefox (Tab, a function key, a chord) ends the batch unused. Firefox can no longer get it, so the module drops it and sends the keys after it again.
        if (answer === "pass") break;
        used++;
        await loop.reading();
        if (answer === "leave") ended = true;
        if (ended || in_insert()) break;
      }
    await writing;

    const saved = session.save();
    const mode: VimFieldMode = ended ? "end" : saved.insert ? "vim_insert" : (PARTS[saved.state.mode] ?? "vim");
    const half_typed_keys = [...loop.typed_keys()];
    const box = mirror.save();
    const edit = net_edit(request.text, box.text);
    const answer: VimFieldAnswer = {
      seq: request.seq,
      used,
      ...(edit && { edit }),
      start: box.start,
      end: box.end,
      backward: Number(box.backward),
      mode,
      pending: (half_typed_keys.length ? half_typed_keys : saved.state.parse.typed).slice(-MAX_PENDING_KEYS),
      ...(note && { note }),
    };
    const answer_text = JSON.stringify(answer);
    let next: VimFieldRecord = { v: RECORD_VERSION, session: request.session, seq: request.seq, answer: answer_text, place: request.place, window_id, is_private, touched_at: deps.now(), box, typed_keys: half_typed_keys, held_keys: [...loop.held_keys()], session_state: saved };
    if (JSON.stringify(next).length > MAX_RECORD_CHARS) next = { ...next, box: { ...box, undo: [], redo: [] }, session_state: { ...saved, history: undefined } };
    // The answer waits for the write, so it never gets ahead of the stored session. A failed write lands nothing, and the module ends the session.
    try {
      await write_entries(turn, [...entries.filter((entry) => entry.window_id !== window_id), next]);
    } catch (error) {
      throw new RuntimeRefusal(`The vim session could not be stored (${error instanceof Error ? error.message : String(error)})`);
    }
    return answer_text;
  }

  return {
    // The `vim_field.keys` request. Answers the JSON text of a `VimFieldAnswer`, or throws a refusal.
    keys(request: VimFieldRequest): Promise<string> {
      const now = deps.now();
      recent = [...recent.filter((at) => now - at < 1000), now];
      if (running) return Promise.reject(new RuntimeRefusal("A vim request is still running"));
      if (recent.length > MAX_REQUESTS_PER_SECOND) return Promise.reject(new RuntimeRefusal("Too many vim requests"));
      running = true;
      return in_turn((turn) => run(request, turn)).finally(() => {
        running = false;
      });
    },
    // The `vim_field.end` push. Running it twice changes nothing, and an old one never removes a newer session.
    end: (session: number): Promise<void> =>
      in_turn(async (turn) => {
        const entries = (await read_stored()).filter(is_entry);
        const known = entries.find((entry) => entry.session === session);
        if (!known && entries.some((entry) => entry.session > session)) return;
        const mark: EndedSession = { v: RECORD_VERSION, session, ended: true, ...(known?.window_id !== undefined && { window_id: known.window_id }), is_private: known?.is_private ?? false, touched_at: known?.touched_at ?? deps.now() };
        // A mark with no window replaces the last one, which is of an older session.
        await write_entries(turn, [...entries.filter((entry) => entry !== known && (mark.window_id !== undefined || entry.window_id !== undefined)), mark]);
      }),
    window_removed: (window_id: number): Promise<boolean> => drop_when((record) => record.window_id === window_id),
    // The window check runs in the queue, so a session that a new private window just started is never dropped.
    clear_private_without_window: (has_private_window: () => Promise<boolean>): Promise<boolean> => drop_when(async (record) => record.is_private && !(await has_private_window())),
    // The setting went off.
    clear: (): Promise<boolean> => drop_when(() => true),
    // At each background start and on a timer.
    drop_idle: (): Promise<boolean> => drop_when((record) => deps.now() - record.touched_at >= VIM_FIELD_IDLE_MS),
  };
}

export type VimField = ReturnType<typeof create_vim_field>;

// The module's two kinds. A request whose args fail the checks between them is refused before it reaches the session.
export function vim_field_handlers(vim_field: Pick<VimField, "keys" | "end">): Record<"vim_field.keys" | "vim_field.end", (args: ModuleArgs) => Promise<string | void>> {
  return {
    "vim_field.keys": (args) => {
      const request = vim_field_request_of(args);
      return request ? vim_field.keys(request) : Promise.reject(new RuntimeRefusal("The vim request has the wrong shape"));
    },
    "vim_field.end": async ({ session }) => {
      if (Number.isSafeInteger(session) && (session as number) > 0) await vim_field.end(session as number);
    },
  };
}
