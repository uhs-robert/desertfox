// One set of hint labels across every frame of a tab, for `hint --frames=all_frames`. The keyboard frame starts a session, every frame that runs the hints bundle reports how many candidates it found, and the background hands out one prefix-free label set. The keyboard frame keeps the typing rules and sends its typed prefix and its pick here, and this passes them on to the frames that own the labels.
// The session lives in `storage.session`, so a restarted background still routes typed keys and picks. Only the wait for reports is in memory: a restart ends it, and the keyboard frame's start request fails with it.
// Nothing on the wait awaits a browser call: Firefox can leave an injection or a message to a navigating frame unanswered, and only the deadline ends the wait then.

import { clean_letters, make_labels } from "../shared/hints/labels.ts";
import type { HintFramesPickAnswer, HintFramesStart, HintFramesStartAnswer, HintFramesTyped, HintFramesMessage, Outcome } from "../shared/messages/index.ts";
import { HINT_FRAMES_STORAGE_PREFIX } from "../shared/config/storage_keys.ts";
import { keep_chain, refused_as, best_effort } from "../shared/swallow.ts";

declare const browser: MessagingBrowser;

// Slow ad frames answer late, and a frame that has not reported by then gets no labels. The labels already drawn are never redrawn for it.
export const HINT_FRAMES_WAIT_MS = 500;

// A pick the owner frame never answers (it navigated mid-pick and Firefox leaves the message unanswered) ends as a gone frame. Above the 20 s image copy, the slowest honest answer.
export const HINT_FRAMES_PICK_MS = 25_000;

type SessionStorage = Pick<typeof browser.storage.session, "get" | "set" | "remove">;

export type HintFramesDeps = {
  storage: SessionStorage;
  // Runs the hints bundle in every frame of the tab that takes scripts, or only in `frame_id`, and resolves with each frame that ran it and whether the bundle registered there. A frame without a content script, the blank document a frame shows until its first page commits, runs the bundle but cannot register, so it cannot answer until its page loads. With every frame, a frame that refuses scripts is left out of the answer; the call rejects only when the bundle throws in a frame or no frame took it. With one frame, a refusal or a gone frame rejects. May never settle.
  inject_all: (tab_id: number, frame_id?: number) => Promise<InjectedFrame[]>;
  // Calls `on_loaded` with each frame of the tab whose document finishes parsing, and its parent when Firefox names it, until the returned stop runs. A frame that commits its page after the first injection is reached this way.
  watch_loaded_frames: (tab_id: number, on_loaded: (frame_id: number, parent_frame_id?: number) => void) => () => void;
  // Each frame of the tab with its parent, the top frame's parent -1.
  frame_tree: (tab_id: number) => Promise<FrameEdge[]>;
  // The cross-origin frame that took the focus on load and was handed back to the top page, if one is still recorded. See `tab_modes.ts`.
  parked_frame: (tab_id: number) => Promise<number | undefined>;
  // The parked frame is gone: end its record and tell the top page.
  unpark: (tab_id: number, frame_id: number) => Promise<void>;
  // To one frame, or with no frame to every frame of the tab.
  send: (tab_id: number, message: HintFramesMessage, frame_id?: number) => Promise<unknown>;
  new_session_id: () => string;
  set_timer: (callback: () => void, delay_ms: number) => unknown;
  clear_timer: (handle: unknown) => void;
  wait_ms: number;
  pick_ms: number;
};

export type InjectedFrame = { frame_id: number; registered: boolean };

export type FrameEdge = { frame_id: number; parent_frame_id: number };

// Frame ids are object keys here, because the session goes through storage.
// `reports` fills while the session collects. `labels` replaces it once the labels are out, and from then on the session takes no report.
export type HintFramesSession = {
  session_id: string;
  keyboard_frame: number;
  reports?: Record<string, number>;
  labels?: Record<string, string[]>;
};

// Which frames a run asks. Every frame for `frames=all_frames`. Otherwise only the parked frame, or none when no frame is parked, so the keyboard frame's own labels come out at once.
type Targets = { parked: number | undefined; every: boolean };

// The in-memory side of a wait: the frames the first injection registered in, the frames it found still without a page, the frames that loaded later and registered, the frames whose late injection is still out (once per injection), the frames reported hidden with the frames that named them, each frame's parent, the call that ends the wait, and the candidate texts of the frames that reported. The texts stay out of storage.session: they can be hundreds of KB, and a restart ends the wait anyway.
type Wait = { expected?: Set<string>; loading: Set<string>; late: Set<string>; joining: string[]; hidden: Map<string, Set<string>>; parents: Map<string, string>; wake: () => void; texts: Record<string, string[]> };

const key_of = (tab_id: number): string => HINT_FRAMES_STORAGE_PREFIX + tab_id;

const whole_count = (count: unknown): count is number => Number.isInteger(count) && (count as number) >= 0;

// More than any page puts in one frame. The list comes from a frame of any site, so it is cut there.
const MAX_HIDDEN_FRAMES = 256;

// A frame counts as hidden only once the frame tree or its load event shows that its own parent named it: a frame cannot take a sibling or another frame's child out of the wait. Until then it is waited for. A frame inside a hidden frame shows nothing either. The walk stops after as many steps as there are frames, so a bad parent record cannot loop it.
const is_hidden = (wait: Wait, frame_id: string): boolean => {
  let id: string | undefined = frame_id;
  for (let steps = 0; id !== undefined && steps <= wait.parents.size; steps++, id = wait.parents.get(id)) {
    const named_by = wait.hidden.get(id);
    const parent = wait.parents.get(id);
    if (named_by && parent !== undefined && named_by.has(parent)) return true;
  }
  return false;
};

// The ids of the child frames that `named_by` found with no part in its view. Anything else in the list is dropped.
const hide_frames = (wait: Wait, frame_ids: unknown, named_by: number) => {
  if (!Array.isArray(frame_ids)) return;
  for (const frame_id of frame_ids.slice(0, MAX_HIDDEN_FRAMES)) if (Number.isInteger(frame_id) && frame_id > 0) wait.hidden.set(String(frame_id), (wait.hidden.get(String(frame_id)) ?? new Set()).add(String(named_by)));
};

// One text per candidate: a report that sends none, or too few, leaves "" for the rest.
const texts_for = (count: number, texts: unknown): string[] => Array.from({ length: count }, (_, index) => (Array.isArray(texts) && typeof texts[index] === "string" ? texts[index] : ""));

const is_pick_answer = (answer: unknown): answer is HintFramesPickAnswer => typeof (answer as Outcome | undefined)?.ok === "boolean";

const FRAME_GONE: Outcome = { ok: false, message: "The frame of that hint is gone" };
const NO_SESSION: Outcome = { ok: false, message: "The hints of the other frames have ended" };

// The top frame first, then the others by id, so the shortest labels go to the top page. Each frame's labels follow its own order, best first.
export function assign_labels(reports: Record<string, number>, letters: readonly string[]): Record<string, string[]> {
  const frames = Object.entries(reports).filter(([, count]) => count > 0).sort(([a], [b]) => Number(a) - Number(b));
  const all = make_labels(frames.reduce((sum, [, count]) => sum + count, 0), letters);
  let next = 0;
  return Object.fromEntries(frames.map(([frame_id, count]) => [frame_id, all.slice(next, (next += count))]));
}

export function create_hint_frames(deps: HintFramesDeps) {
  // One read-then-write at a time, so two reports together do not drop each other's frame.
  let chain: Promise<unknown> = Promise.resolve();
  const in_turn = <T>(step: () => Promise<T>): Promise<T> => {
    const run = chain.then(step);
    chain = keep_chain(run);
    return run;
  };
  const waits = new Map<string, Wait>();

  const read = async (tab_id: number): Promise<HintFramesSession | undefined> => (await deps.storage.get(key_of(tab_id)))[key_of(tab_id)] as HintFramesSession | undefined;
  const write = (tab_id: number, session: HintFramesSession) => deps.storage.set({ [key_of(tab_id)]: session });
  const end_wait = (session: HintFramesSession | undefined) => session && waits.get(session.session_id)?.wake();
  // A hidden frame is waited for in no set, whichever came first: its report, its load, its injection or the parent's word that it is hidden. A report it sent still counts.
  const wake_when_all_reported = (session: HintFramesSession) => {
    const wait = waits.get(session.session_id);
    if (!wait?.expected) return;
    const shown = (frame_id: string) => !is_hidden(wait, frame_id);
    if (wait.joining.some(shown)) return;
    const reported = session.reports ?? {};
    const loaded = [...wait.loading].filter(shown).every((frame_id) => wait.late.has(frame_id));
    if (loaded && [...wait.expected, ...wait.late].filter(shown).every((frame_id) => frame_id in reported)) wait.wake();
  };
  const wake_if_all_reported = (tab_id: number, session_id: string) => void in_turn(() => read(tab_id)).then((session) => session?.session_id === session_id && wake_when_all_reported(session));
  // The session the frame may act on: the tab's current one, with its labels out, and only for the frame that started it.
  const labeled_for = async (tab_id: number, frame_id: number, session_id: string): Promise<HintFramesSession | undefined> => {
    const session = await in_turn(() => read(tab_id));
    return session?.session_id === session_id && session.labels && session.keyboard_frame === frame_id ? session : undefined;
  };
  // A frame that navigated keeps its id, so the session id in every message lets its new page ignore what was meant for the old one.
  const send_quietly = (tab_id: number, message: HintFramesMessage, frame_id?: number) => best_effort(deps.send(tab_id, message, frame_id));

  // The keyboard frame's own count is in already, so only the other frames race the deadline.
  async function collect(tab_id: number, session_id: string, args: Record<string, unknown>, own: Wait["texts"], targets: Targets, keyboard_frame: number, hidden_frames: unknown): Promise<Wait["texts"]> {
    let wake!: () => void;
    const woken = new Promise<void>((resolve) => (wake = resolve));
    const wait: Wait = { loading: new Set(), late: new Set(), joining: [], hidden: new Map(), parents: new Map(), wake, texts: own };
    hide_frames(wait, hidden_frames, keyboard_frame);
    waits.set(session_id, wait);
    const timer = deps.set_timer(wake, deps.wait_ms);
    const stop_watching = targets.every
      ? deps.watch_loaded_frames(tab_id, (frame_id, parent_frame_id) => {
          if (parent_frame_id !== undefined && parent_frame_id >= 0) wait.parents.set(String(frame_id), String(parent_frame_id));
          void join_loaded_frame(tab_id, session_id, args, frame_id, wait);
        })
      : undefined;
    // The tree confirms who named a hidden frame, and a parked run needs that too: its one frame can be the hidden one. Nothing on the wait waits for it.
    void refused_as(deps.frame_tree(tab_id), []).then((edges) => {
      for (const { frame_id, parent_frame_id } of edges) if (parent_frame_id >= 0 && !wait.parents.has(String(frame_id))) wait.parents.set(String(frame_id), String(parent_frame_id));
      wake_if_all_reported(tab_id, session_id);
    });
    // The bundle must run before the ask, or a frame that loads it now misses the ask. An injection that rejects leaves the count unknown, and the deadline ends the wait.
    if (!targets.every && targets.parked === undefined) wake();
    else
      void deps.inject_all(tab_id, targets.every ? undefined : targets.parked).then(
        (injected) => {
          wait.expected = new Set(injected.filter((frame) => frame.registered).map((frame) => String(frame.frame_id)));
          // A frame still without its page holds the wait until it loads and joins, or until the deadline.
          if (targets.every) for (const frame of injected) if (!frame.registered && !wait.late.has(String(frame.frame_id))) wait.loading.add(String(frame.frame_id));
          return ask_frames(tab_id, session_id, args, targets);
        },
        // A parked frame that refuses is gone: nothing else is coming, so the wait ends and the record goes with it.
        () => {
          if (targets.every) return ask_frames(tab_id, session_id, args, targets);
          wake();
          return deps.unpark(tab_id, targets.parked!);
        },
      );
    try {
      await woken;
    } finally {
      deps.clear_timer(timer);
      stop_watching?.();
      waits.delete(session_id);
    }
    return wait.texts;
  }

  // A frame that finished parsing a document may hold a new page: one that committed after the first injection, or one it navigated to since. That page has no bundle and never heard the ask, and a count from the frame's old page would buy labels the new one cannot draw. So the old count goes, and the frame is injected again and asked if the bundle registers there. A frame whose document is still the one that reported answers the second ask with its count again. The wait holds while the injection is out, and the deadline still ends it.
  async function join_loaded_frame(tab_id: number, session_id: string, args: Record<string, unknown>, frame_id: number, wait: Wait): Promise<void> {
    if (waits.get(session_id) !== wait) return;
    // Its load event can be what names its parent, so the frame may have been the last one the wait held for.
    if (is_hidden(wait, String(frame_id))) return wake_if_all_reported(tab_id, session_id);
    wait.joining.push(String(frame_id));
    let registered = false;
    try {
      registered = (await refused_as(deps.inject_all(tab_id, frame_id), [])).some((frame) => frame.frame_id === frame_id && frame.registered);
    } finally {
      wait.joining.splice(wait.joining.indexOf(String(frame_id)), 1);
    }
    if (registered) wait.late.add(String(frame_id));
    const session = await in_turn(async () => {
      const current = await read(tab_id);
      if (waits.get(session_id) !== wait || current?.session_id !== session_id || !current.reports) return undefined;
      // The keyboard frame's count came with the start, and it answers no collect. A frame found hidden during its injection keeps what it reported.
      if (current.keyboard_frame === frame_id || is_hidden(wait, String(frame_id))) return current;
      // A refusal can come from a frame already on its way to another page, so the frame holds the wait like a loading one, until that page joins or the deadline.
      if (!registered) (wait.expected?.delete(String(frame_id)), wait.late.delete(String(frame_id)), wait.loading.add(String(frame_id)));
      if (!(String(frame_id) in current.reports)) return current;
      const { [String(frame_id)]: _old, ...reports } = current.reports;
      delete wait.texts[frame_id];
      const next = { ...current, reports };
      await write(tab_id, next);
      return next;
    });
    if (!session) return;
    if (registered && session.keyboard_frame !== frame_id && !is_hidden(wait, String(frame_id))) void send_quietly(tab_id, { type: "hint_frames_collect", session_id, args }, frame_id);
    wake_when_all_reported(session);
  }

  // A newer run can start while this one's injection runs. Its frames keep the latest ask only, so an ask for a session that has ended must not go out after the newer one. An injection that answers after the deadline asks nobody, because the labels are out.
  async function ask_frames(tab_id: number, session_id: string, args: Record<string, unknown>, targets: Targets): Promise<void> {
    const session = await in_turn(() => read(tab_id));
    if (!waits.has(session_id) || session?.session_id !== session_id) return;
    void send_quietly(tab_id, { type: "hint_frames_collect", session_id, args }, targets.every ? undefined : targets.parked);
    wake_when_all_reported(session);
  }

  return {
    // A new run in the tab ends the one before, in every frame.
    start: async (tab_id: number, frame_id: number, request: Pick<HintFramesStart, "letters" | "args" | "count" | "texts" | "hidden_frames">): Promise<HintFramesStartAnswer> => {
      const session_id = deps.new_session_id();
      const replaced = await in_turn(async () => {
        const old = await read(tab_id);
        await write(tab_id, { session_id, keyboard_frame: frame_id, reports: whole_count(request.count) ? { [frame_id]: request.count } : {} });
        end_wait(old);
        return old;
      });
      if (replaced) void send_quietly(tab_id, { type: "hint_frames_end", session_id: replaced.session_id });
      const every = request.args.frames === "all_frames";
      const targets = { every, parked: every ? undefined : await deps.parked_frame(tab_id) };
      const texts = await collect(tab_id, session_id, request.args, whole_count(request.count) ? { [frame_id]: texts_for(request.count, request.texts) } : {}, targets, frame_id, request.hidden_frames);
      const labeled = await in_turn(async () => {
        const session = await read(tab_id);
        if (session?.session_id !== session_id) return undefined;
        const { reports, ...rest } = session;
        const next = { ...rest, labels: assign_labels(reports ?? {}, clean_letters(request.letters)) };
        await write(tab_id, next);
        return next;
      });
      if (!labeled?.labels) return { ok: false, reason: "ended" };
      const shares = Object.entries(labeled.labels).filter(([owner]) => Number(owner) !== frame_id);
      for (const [owner, labels] of shares) void send_quietly(tab_id, { type: "hint_frames_labels", session_id, labels }, Number(owner));
      const aligned = Object.entries(labeled.labels).flatMap(([owner, labels]) => texts_for(labels.length, texts[owner]));
      return { ok: true, session_id, labels: Object.values(labeled.labels).flat(), own_labels: labeled.labels[frame_id] ?? [], texts: aligned };
    },

    // A frame's count, and its child frames with nothing in view. Only the first report of a frame counts, and only while this background waits for the session. A restarted background has no wait, so a report cannot fill a session nobody labels.
    report: (tab_id: number, frame_id: number, session_id: string, count: unknown, texts?: unknown, hidden_frames?: unknown): Promise<void> =>
      in_turn(async () => {
        const wait = waits.get(session_id);
        if (!whole_count(count) || !wait) return;
        const session = await read(tab_id);
        if (session?.session_id !== session_id || !session.reports) return;
        hide_frames(wait, hidden_frames, frame_id);
        if (String(frame_id) in session.reports) return wake_when_all_reported(session);
        const next = { ...session, reports: { ...session.reports, [frame_id]: count } };
        await write(tab_id, next);
        wait.texts[frame_id] = texts_for(count, texts);
        wake_when_all_reported(next);
      }),

    typed: async (tab_id: number, frame_id: number, session_id: string, typed: string, text_mode?: Pick<HintFramesTyped, "matches" | "active"> | undefined): Promise<void> => {
      const session = await labeled_for(tab_id, frame_id, session_id);
      if (!session?.labels) return;
      const others = Object.keys(session.labels).map(Number).filter((owner) => owner !== frame_id);
      for (const owner of others) void send_quietly(tab_id, { type: "hint_frames_typed", session_id, typed, ...text_mode }, owner);
    },

    // The owner's answer is the pick's. It waits on another frame, so it runs outside the turn.
    pick: async (tab_id: number, frame_id: number, session_id: string, label: string, keys?: string[]): Promise<HintFramesPickAnswer> => {
      const session = await labeled_for(tab_id, frame_id, session_id);
      if (!session?.labels) return NO_SESSION;
      const owner = Object.entries(session.labels).find(([, labels]) => labels.includes(label))?.[0];
      if (owner === undefined) return { ok: false, message: `No hint has the label ${label}` };
      let timer: unknown;
      const deadline = new Promise<undefined>((resolve) => (timer = deps.set_timer(() => resolve(undefined), deps.pick_ms)));
      const reply = refused_as(deps.send(tab_id, { type: "hint_frames_pick", session_id, label, ...(keys && { keys }) }, Number(owner)), undefined);
      try {
        const answer = await Promise.race([reply, deadline]);
        return is_pick_answer(answer) ? answer : FRAME_GONE;
      } finally {
        deps.clear_timer(timer);
      }
    },

    // To every frame, so a frame that reported late drops its candidates too.
    end: async (tab_id: number, frame_id: number, session_id: string): Promise<void> => {
      const ended = await in_turn(async () => {
        const session = await read(tab_id);
        if (session?.session_id !== session_id || session.keyboard_frame !== frame_id) return false;
        await deps.storage.remove(key_of(tab_id));
        end_wait(session);
        return true;
      });
      if (ended) void send_quietly(tab_id, { type: "hint_frames_end", session_id });
    },

    // To every frame, because the session that picked the hover is gone and the frame that holds the hover is not known. A frame that no pick of that session hovered ignores it.
    unhover: (tab_id: number, session_id: string): Promise<void> => send_quietly(tab_id, { type: "hint_frames_unhover", session_id }).then(() => undefined),

    // A load replaces every frame, so nothing is left to tell. An address change the page makes itself keeps the frames and the session.
    navigated: (tab_id: number, change: { status?: string | undefined; url?: string | undefined }): Promise<void> => (change.status === "loading" && change.url === undefined ? forget(tab_id) : Promise.resolve()),

    forget,
  };

  function forget(tab_id: number): Promise<void> {
    return in_turn(async () => {
      const session = await read(tab_id);
      if (!session) return;
      await deps.storage.remove(key_of(tab_id));
      end_wait(session);
    });
  }
}

export type HintFrames = ReturnType<typeof create_hint_frames>;

export function browser_hint_frames_deps(): Omit<HintFramesDeps, "parked_frame" | "unpark"> {
  return {
    storage: browser.storage.session,
    // Document start runs the bundle at once, so a frame that still loads reports instead of holding the labels until it is idle. The bundle registers once per page, so a frame that has it already only counts.
    // This skips the bundle host's load map. In a frame the user never entered, the bundle starts the waiting content script first, so the frame answers too.
    // The bundle's last statement answers the frame's id and whether it registered there (the footer of hints.js in tools/build.mjs).
    inject_all: async (tab_id, frame_id) => (await browser.tabs.executeScript(tab_id, { file: "hints.js", runAt: "document_start", ...(frame_id === undefined ? { allFrames: true, matchAboutBlank: true } : { frameId: frame_id }) })).filter((answer): answer is InjectedFrame => typeof (answer as InjectedFrame | undefined)?.frame_id === "number"),
    // Firefox sends `parentFrameId` with the event, though its schema leaves it out.
    watch_loaded_frames: (tab_id, on_loaded) => {
      const listener = ({ tabId, frameId, parentFrameId }: { tabId: number; frameId: number; parentFrameId?: number }) => void (tabId === tab_id && on_loaded(frameId, parentFrameId));
      browser.webNavigation.onDOMContentLoaded.addListener(listener);
      return () => browser.webNavigation.onDOMContentLoaded.removeListener(listener);
    },
    frame_tree: async (tab_id) => ((await browser.webNavigation.getAllFrames({ tabId: tab_id })) ?? []).map((frame) => ({ frame_id: frame.frameId, parent_frame_id: frame.parentFrameId })),
    send: (tab_id, message, frame_id) => browser.tabs.sendMessage(tab_id, message, frame_id === undefined ? {} : { frameId: frame_id }),
    new_session_id: () => crypto.randomUUID(),
    set_timer: (callback, delay_ms) => setTimeout(callback, delay_ms),
    clear_timer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    wait_ms: HINT_FRAMES_WAIT_MS,
    pick_ms: HINT_FRAMES_PICK_MS,
  };
}
