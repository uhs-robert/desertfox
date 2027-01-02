// Loads bundles on first use and holds what they register. A bundle is a script the background injects
// into this frame. It registers through `register_sink_` and `register_handler_` and enters its mode with `set_mode_`.
// main.ts puts all three on `window.desertfox_host`. The host counts every wait on a load, and key_flow holds keys until none is left.

import type { ArgsOf, BundleOf } from "./bundle_calls.ts";
import { last_blurred_element } from "./handlers/page.ts";
import { end_flight, scroll_target } from "./handlers/scroll.ts";
import { BUNDLE_FOR_MODE } from "../shared/bundles.ts";
import type { BundleName } from "../shared/bundles.ts";
import { is_caret_mode, RuntimeRefusal } from "../shared/command.ts";
import type { Mode } from "../shared/command.ts";
import type { Outcome } from "../shared/messages/content.ts";
import { refused_as } from "../shared/swallow.ts";

// Where a sink's mode went. A mode, or "page_hidden" when the tab or page went away while the mode was active.
export type ExitDestination = Mode | "page_hidden";

// Gets each key token while its mode is active. "pass" hands the token on to the keymap.
// `enter` runs once per entry, after the sink is registered. `exit` runs once per exit, whichever path led out.
export type Sink = { on_token_: (token: string, physical?: string | null) => "handled" | "pass"; live_?: () => boolean; enter?: () => void; exit: (destination: ExitDestination) => void };

// What a handler returns: nothing for done, or an Outcome. A promise stays pending while the handler waits on the user. A throw is failed.
export type HandlerResult = void | Outcome | Promise<void | Outcome>;
// `repeat` says that the key that runs it is a held key's repeat. It travels with the run, because a press and its repeats can wait on the same load.
export type BundleHandler = (args: Record<string, unknown>, repeat?: boolean) => HandlerResult;

// What ends a hold: the keys to run ahead of the held ones, none, or true to drop the held keys.
export type HandBack = readonly string[] | boolean | void;

// What a bundle sees of the host.
export type BundleHostApi = {
  // Without a sink the mode has none any more.
  register_sink_: (mode: Mode, sink: Sink | undefined) => void;
  // The args of an id in `bundle_calls.ts` are typed there. Any other id takes a record.
  register_handler_: <Id extends string>(command_id: Id, handler: (args: ArgsOf<Id>, repeat?: boolean) => HandlerResult) => void;
  // Any mode, the same path as a key that changes mode. A bundle uses it to enter its own mode.
  set_mode_: (mode: Mode) => void;
  // No `_` suffix: the key test reads `desertfox_host.get_mode()` through the debugger.
  get_mode: () => Mode;
  // Raised by the `v` and `gV` bindings before they enter caret mode, and read once by the caret sink on entry. Every `mode.set` writes it.
  keep_selection_?: string;
  // Leaves hint or command line mode for the mode it was opened from, and any other mode for normal.
  escape_: () => void;
  // Runs a handler of another bundle, loading that bundle first if needed. The id need not be a registry command: a bundle may offer handlers only its sibling calls. The args are bundle-internal and unchecked by the validator, and may hold functions.
  // The answer is the handler's real outcome, and stays pending while the handler waits on the user. A missing handler or a failed load answers failed.
  run_command_: <Id extends string>(command_id: Id, name: BundleOf<Id>, args: ArgsOf<Id>) => Promise<Outcome>;
  // `copied_chars` is the length of a copy that the notice reports. A notice on the tab page of another add-on says only that.
  show_toast_: (message: string, copied_chars?: number) => void;
  // The field the last Escape left, which a bundle cannot see.
  last_blurred_: () => Element | undefined;
  // The box the vertical scroll keys move now. Ends a smooth scroll in flight first, because the flight state lives in content.js and a copy in a bundle could not cancel it.
  scroll_box_: () => Element;
  // Holds the keys that can bind until `handed_back` settles, then replays its keys ahead of them. The command line hands back this way the keys its frame got after the line ended.
  // `drop_on_hide` ends the hold, with no keys handed back, when the page goes away, so a reply lost to the page cache cannot leave the keys held.
  hold_keys_until_: (handed_back: Promise<HandBack>, drop_on_hide?: boolean) => void;
  // What the current search match can click, while it has the focus, which Enter in item mode clicks in place of the item's own link. A promise while the hints bundle still looks for it, which rejects with no message when something newer, such as Escape or another match, came before the answer. Throws with no message while the Enter that ended the search is still held, whose repeats can arrive with no repeat flag, because the search line hands them back. Set by the caret bundle, which clears it on Escape, and cleared by the item bundle once a move draws the box.
  match_target_?: (() => Element | false | undefined | Promise<Element | undefined>) | undefined;
  // In another add-on's panel: the which-key bundle asked the module for the key list over the page, which the next key closes.
  root_listed_?: boolean;
};

// What main.ts adds to the host a bundle sees: the frame's own answer to `is_editable_element`, which holds the per-site rules (a bundle's copy of editable.ts has none), and the `grab_step_px` the compiled keymap carries.
export type PageHostApi = BundleHostApi & { is_editable_: (element: Element | null) => boolean; grab_step_px_: () => number; pressed_keys_: () => number; frame_parked_: () => boolean; drop_held_: () => void; scroll_by_: (dx: number, dy: number) => void; focused_: () => Element | null; leaf_end_: () => Promise<void>; visual_count_: (count: number | undefined, frame_id?: number) => void; vim_part_: (part: "vim_visual" | "vim_visual_line" | "vim_visual_block" | "vim_replace" | undefined) => void };

export type BundleHostDeps = {
  // Never rejects: a failure answers false. "check" is an ok that the page must confirm (`RunResponse.check`): the host asks again with `retry` when the handler that the load is for has not registered. Firefox skips the script of a page that entered the back-forward cache while it compiled, and still resolves the injection.
  request_bundle_: (name: BundleName, retry?: true) => Promise<boolean | "check">;
  // Runs after a load and everything that waited on it is done, so held keys can replay.
  on_idle_: () => void;
  // Puts keys typed in another document ahead of the held ones, for the next `on_idle_` to replay.
  hold_first_: (tokens: readonly string[]) => void;
  drop_held_: () => void;
  show_error_: (message: string) => void;
  // Without it a bundle's toast goes to show_error_.
  show_toast_?: (message: string, copied_chars?: number) => void;
  set_mode_: (mode: Mode) => void;
  // The frame's own Escape: hint and command line mode return to where they began. Content passes it, a test host may not.
  escape_?: () => void;
};

export const message_of = (error: unknown) => String((error as Error)?.message ?? error);

// Answers the outcome of a call: nothing is done, a throw is failed. Calls the handler on the spot, so a sync handler still runs in the caller's turn.
export function settle(call: () => HandlerResult): Promise<Outcome> {
  return new Promise<HandlerResult>((resolve) => resolve(call())).then(
    (result) => (result as Outcome | undefined) ?? { ok: true },
    (error: unknown): Outcome => ({ ok: false, message: message_of(error) }),
  );
}

export function create_bundle_host() {
  const sinks = new Map<Mode, Sink | undefined>();
  const handlers = new Map<string, BundleHandler>();
  // "hidden": the page went into the back-forward cache before the answer came, which then never comes.
  const loads = new Map<BundleName, Promise<boolean | "hidden">>();
  // A bundle registers its handlers as its script runs, a little before its load answers. Calls queued on the load run when it answers, so until then a new call queues behind them.
  const unanswered = new Set<BundleName>();
  let deps: BundleHostDeps;
  let waiting = 0;
  const waiting_on_sink_bundle = new Map<BundleName, number>();
  let current_mode: Mode = "normal";
  // The holds that `page_hidden_` ends: a lost reply must not leave the keys held after the page returns from the page cache.
  const ending_on_hide = new Set<() => void>();
  // The loads still waiting for an answer, which a pagehide ends.
  const loads_ending_on_hide = new Set<() => void>();

  // A second call joins the first load. A failed load is forgotten, so the next call tries again.
  // Keys stay held until `after` has run, because `after` may change the mode they replay in.
  // `hold` false is for work that does not decide how keys replay, such as drawing, so keys do not wait for it.
  // `expects` is a handler the bundle must register, for the load to confirm against.
  function after_load(name: BundleName, after: (loaded: boolean, hidden: boolean) => void, hold = true, expects?: string): void {
    let started = loads.get(name);
    if (!started) {
      let end_on_hide!: () => void;
      const asked = (async () => {
        const answer = await deps.request_bundle_(name);
        if (answer !== "check") return answer;
        return expects === undefined || handlers.has(expects) ? true : (await deps.request_bundle_(name, true)) !== false;
      })();
      // A page in the back-forward cache never gets the answer, and a page that unloads needs none, so a load that a pagehide failed meets no late answer.
      started = Promise.race([asked, new Promise<"hidden">((resolve) => loads_ending_on_hide.add((end_on_hide = () => resolve("hidden"))))]);
      loads.set(name, started);
      unanswered.add(name);
      // Registered ahead of every `after`, so the calls queued on the load run before a new call can take the fast path.
      void started.then((loaded) => (loads_ending_on_hide.delete(end_on_hide), unanswered.delete(name), loaded === true || loads.delete(name)));
    }
    const sink_bundle = hold && Object.values(BUNDLE_FOR_MODE).includes(name);
    if (hold) waiting++;
    if (sink_bundle) waiting_on_sink_bundle.set(name, (waiting_on_sink_bundle.get(name) ?? 0) + 1);
    void started.then((answer) => {
      const loaded = answer === true;
      try {
        after(loaded, answer === "hidden");
      } catch (error) {
        deps.show_error_((error as Error).message);
      }
      const done = () => {
        if (hold) waiting--;
        if (sink_bundle) waiting_on_sink_bundle.set(name, waiting_on_sink_bundle.get(name)! - 1);
        deps.on_idle_();
      };
      // A failed load answers its callers first and keeps its hold a turn longer: the held keys replay once they have left the mode that waited on it, and a key pressed meanwhile queues behind them.
      if (loaded) done();
      else setTimeout(done);
    });
  }

  // Runs a command whose code sits in a bundle, loading the bundle first if needed. `missing` is the failure for a bundle that registers nothing.
  // This call holds keys for the load only, never while the handler's promise is pending. A captured-key leaf holds them itself, through `hold_keys_until_`.
  // `args` reaches the handler as given. Nothing validates it, so it holds whatever the caller and the handler agree on, functions included. Take it only from bundle code, never from keymap or command-line input, which the registry validates first.
  // `hold` false is for drawing, which nobody awaits, so a failure there goes to `show_error_`.
  function run_command_<Id extends string>(command_id: Id, name: BundleOf<Id>, args: ArgsOf<Id>, missing: string, hold?: boolean, repeat?: boolean): Promise<Outcome>;
  function run_command_(command_id: string, name: BundleName, args: Record<string, unknown>, missing: string, hold = true, repeat?: boolean): Promise<Outcome> {
    const run = !unanswered.has(name) && handlers.get(command_id);
    const answer = run
      ? settle(() => run(args, repeat))
      : new Promise<Outcome>((resolve) =>
          after_load(
            name,
            (loaded, hidden) =>
              resolve(
                settle(() => {
                  // A load the page left behind fails with no message, since it is no fault to show, and runs nothing on the page that left, even when the bundle registered.
                  if (hidden) throw new RuntimeRefusal("");
                  const registered = handlers.get(command_id);
                  if (!registered) throw new RuntimeRefusal(loaded ? missing : `DesertFox could not load ${name}`);
                  return registered(args, repeat);
                }),
              ),
            hold,
            command_id,
          ),
        );
    if (!hold) void answer.then((outcome) => outcome.ok || !outcome.message || deps.show_error_(outcome.message));
    return answer;
  }

  // Runs a mode change now, or after caret.js has loaded if it is loading: a caret mode set meanwhile waits on that load, and a later change must not overtake it. A load for a caret command such as a search holds the changes too, for a few ms at most.
  // Keys need no such wait, because key_flow holds them while a sink bundle loads.
  function in_mode_order_(change: () => void): void {
    if (unanswered.has("caret")) after_load("caret", (_loaded, hidden) => hidden || change());
    else change();
  }

  // A caret mode is set by the caret bundle's `caret.mode`, after its sink is in, as hint and cmdline mode are set by their own bundles. Its sink then sees enter and exit in the order of the changes, however slowly caret.js loads.
  // Only a caret mode that waits on caret.js answers a promise, failed when caret.js does not load or registers no `caret.mode`.
  const set_mode_ = (mode: Mode): void | Promise<Outcome> =>
    is_caret_mode(mode) && !sinks.has(mode) ? run_command_("caret.mode", "caret", { mode }, "needs caret mode") : in_mode_order_(() => deps.set_mode_(mode));

  return {
    connect: (next: BundleHostDeps) => {
      deps = next;
    },
    // Loads a bundle ahead of its first call. Keys do not wait for it, and a failed load is forgotten, so the call that needs the bundle tries again and reports the failure.
    preload_: (name: BundleName): void => after_load(name, () => {}, false),
    // A new key in a hint pick skips the captured-key holds, because a macro replay holds keys while its pick waits for its labels. Held keys still wait, so none drains into the pick.
    is_loading_: (taking?: boolean) => waiting > (taking && current_mode == "hint" ? ending_on_hide.size : 0),
    // The bundles loading now that register a sink, so their mode may take keys once the load is done.
    loading_sink_bundles_: (): BundleName[] => [...waiting_on_sink_bundle].filter(([, count]) => count > 0).map(([name]) => name),
    sink_of_: (mode: Mode) => sinks.get(mode),
    has_handler_: (command_id: string) => handlers.has(command_id),
    run_command_,
    set_mode_,
    in_mode_order_,
    // Called on every mode change: the mode left exits its sink and the mode entered enters its own. `set_mode_` sets a mode with a sink only once its sink is in.
    enter_mode_: (next: Mode): void => {
      const left = current_mode;
      current_mode = next;
      sinks.get(left)?.exit(next);
      sinks.get(next)?.enter?.();
      // The page bundle takes the frame back to the mode a one-shot normal command came from. Only a loaded bundle hears, so its start reads the mode it missed.
      void handlers.get("once.mode")?.({ mode_: next });
    },
    // The tab or page went away. Held keys are dropped, so none acts out of sight. A mode with a sink ends and the page returns to normal mode.
    // `left` is the pagehide of a document that leaves. A load still waiting then fails, so it holds no keys and the next call loads again: the answer never reaches a page in the back-forward cache. A tab switch keeps the load, whose answer still comes.
    page_hidden_: (left?: Event): void => {
      // Ahead of the releases, which replay what is left.
      deps.drop_held_();
      for (const release of [...ending_on_hide]) release();
      if (left) for (const end of [...loads_ending_on_hide]) end();
      const sink = sinks.get(current_mode);
      if (!sink) return;
      current_mode = "normal";
      sink.exit("page_hidden");
      deps.set_mode_("normal");
    },
    // What a bundle sees.
    api: {
      register_sink_: (mode, sink) => void sinks.set(mode, sink),
      register_handler_: (command_id, handler) => void handlers.set(command_id, handler as BundleHandler),
      set_mode_: (mode) => void set_mode_(mode),
      get_mode: () => current_mode,
      escape_: () => in_mode_order_(() => deps.escape_?.()),
      run_command_: (command_id, name, args) => run_command_(command_id, name, args, `${name} has no ${command_id}`),
      show_toast_: (message: string, copied_chars?: number) => (deps.show_toast_ ?? deps.show_error_)(message, copied_chars),
      last_blurred_: last_blurred_element,
      scroll_box_: () => (end_flight(), scroll_target("y")),
      hold_keys_until_: (handed_back, drop_on_hide?: boolean) => {
        waiting++;
        const release = (answer?: HandBack) => {
          // A hold ends once, by its reply or by the page going away, whichever comes first.
          if (!ending_on_hide.delete(release) && drop_on_hide) return;
          // Another frame's or the command line's keys can arrive after the hide emptied the queue.
          if (answer === true || document.hidden) deps.drop_held_();
          else if (answer) deps.hold_first_(answer);
          waiting--;
          deps.on_idle_();
        };
        if (drop_on_hide) ending_on_hide.add(release);
        void refused_as(handed_back, undefined).then(release);
      },
      root_listed_: false,
    } satisfies BundleHostApi,
  };
}

export type BundleHost = ReturnType<typeof create_bundle_host>;
