// The macro being recorded. The state lives in `storage.session`, so a background restart keeps it and every tab can show it. A normal window and the private windows each have one, apart.
// It listens at the same `record_step` seam as `.`, but takes every step, failed ones too: a step that fails when recorded fails again on replay and stops the macro.

import { registry } from "../shared/registry/builtin.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import type { CommandDef } from "../shared/command.ts";
import type { BoundInvocation } from "../shared/invocation.ts";
import { COMMAND_KEYS } from "../shared/vim_session/key_loop.ts";
import { CLICK_KEY } from "../shared/vim_session/vim_insert_record.ts";
import { joined_vim_keys } from "../shared/vim_session/vim_macro.ts";
import { can_repeat } from "./record_step.ts";
import type { RecordStep, StepOrigin, StepOutcome } from "./record_step.ts";
import { as_stored } from "./repeat_memory.ts";
import { MACRO_RECORDING_PRIVATE_STORAGE_KEY, MACRO_RECORDING_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { create_write_queue } from "./store_turns.ts";
import { is_replaying } from "./macro_replay.ts";
import { best_effort, refused_as } from "../shared/swallow.ts";
import type { ToastKind } from "../shared/messages/index.ts";
import { send_to_tab, show_toast_on_tab } from "./browser_deps.ts";

declare const browser: MessagingBrowser;

// `from_addon`: a step came from a page of another add-on, so the whole macro stays off the disk.
// `full`: a request no longer fit, so later steps are dropped too and the toast shows once.
export type Recording = { register: string; steps: BoundInvocation[]; from_addon?: true; full?: true };

type SessionArea = Pick<typeof browser.storage.session, "get" | "set" | "remove">;

export type MacroRecorderDeps = {
  session: () => SessionArea;
  // Every tab reads its keymap again, because recording swaps the record key for the stop key and shows the badge.
  tell_tabs: () => Promise<void>;
  get_command?: (id: string) => CommandDef | undefined;
  is_replaying?: () => boolean;
  // Says once per recording that a request did not fit.
  tell_full?: (is_private: boolean) => Promise<void>;
  // Says that a click in an insert is not in the macro.
  tell_click?: (is_private: boolean) => Promise<void>;
};

// A recording takes no more steps past this, so a long session cannot grow `storage.session` without end.
export const MAX_RECORDED_STEPS = 1000;

const key_of = (is_private: boolean) => (is_private ? MACRO_RECORDING_PRIVATE_STORAGE_KEY : MACRO_RECORDING_STORAGE_KEY);

const is_recording = (value: unknown): value is Recording => typeof (value as Recording | undefined)?.register === "string" && Array.isArray((value as Recording).steps);

// Starting and stopping a recording are the macro's own business, and a nested `macro.play` stays so macros can call macros.
// `command.repeat` runs the saved steps through the router, which records them. Keeping it too would replay them twice.
// The page reports a vim key's command as well, but only the vim session knows the whole command (`d` and then `w`) and whether the field is secret, so its `vim.keys` step is the one kept.
// A register paste in insert mode is in the typed text already, as any paste is.
const NEVER_RECORDED = new Set(["macro.record", "macro.stop", "command.repeat", "register.paste", ...Object.keys(COMMAND_KEYS)]);

export function create_macro_recorder(deps: MacroRecorderDeps) {
  const in_turn = create_write_queue();

  // Only a command whose args decide (`page.reload --all`) stays out. A command that is simply not repeatable still records, because a macro replays more than `.` does.
  const refuses_replay = (step: BoundInvocation): boolean => {
    const command = deps.get_command?.(step.id);
    return typeof command?.repeatable === "function" && !can_repeat(command, step);
  };

  // A replay's own steps stay out. The `macro.play` that started it ends after the replay, so it is recorded and plays the macro again.
  const replay_running = (): boolean => deps.is_replaying?.() === true;

  async function read(is_private: boolean): Promise<Recording | undefined> {
    const stored = (await deps.session().get(key_of(is_private)))[key_of(is_private)];
    return is_recording(stored) ? stored : undefined;
  }

  const tell_tabs = () => best_effort(deps.tell_tabs());

  async function record_now(steps: readonly BoundInvocation[], outcome: StepOutcome, origin: StepOrigin): Promise<void> {
    // A prompted step runs again, with its value, as the request the command line sends. A hint pick's address opens again when the pick does.
    if (origin.prompted || origin.skip_repeat || origin.held_repeat || origin.vim_insert) return;
    const recording = await read(origin.is_private);
    if (!recording) return;
    if (steps[0]?.id === "vim.keys" && steps[0].args?.keys === CLICK_KEY) {
      if (deps.tell_click) void best_effort(deps.tell_click(origin.is_private));
      return;
    }
    const reached = outcome.failed_step === undefined ? steps : steps.slice(0, outcome.failed_step + 1);
    const kept = reached.filter((step) => !NEVER_RECORDED.has(step.id) && !refuses_replay(step) && (step.id !== "hint.run" || origin.from_pick === true)).map(as_stored);
    if (kept.length === 0 || recording.full === true) return;
    const joined = kept.length === 1 && joined_vim_keys(recording.steps.at(-1), kept[0]!);
    const recorded = joined ? [...recording.steps.slice(0, -1), joined] : [...recording.steps, ...kept];
    // A request that does not fit whole is dropped whole, so a replay never runs half a binding.
    if (recorded.length > MAX_RECORDED_STEPS) {
      await deps.session().set({ [key_of(origin.is_private)]: { ...recording, full: true } });
      if (deps.tell_full) void best_effort(deps.tell_full(origin.is_private));
      return;
    }
    await deps.session().set({ [key_of(origin.is_private)]: { ...recording, steps: recorded, ...(origin.from_addon && { from_addon: true as const }) } satisfies Recording });
  }

  const record: RecordStep = (steps, outcome, origin) => (replay_running() ? Promise.resolve() : in_turn(() => record_now(steps, outcome, origin)));

  // A step from a page takes its turn when the message arrives, while the checks on it still run. Without that, a stop that arrives after it could finish first and the step would be lost.
  const record_page = (checked: Promise<readonly BoundInvocation[] | undefined>, outcome: StepOutcome, origin: StepOrigin): Promise<void> =>
    replay_running() ? Promise.resolve() : in_turn(async () => {
      const steps = await refused_as(checked, undefined);
      if (steps) await record_now(steps, outcome, origin);
    });

  return {
    record,
    record_page,
    // The register being recorded into, or undefined.
    register_of: async (is_private: boolean) => (await read(is_private))?.register,
    start: (register: string, is_private: boolean) =>
      in_turn(async () => {
        const recording = await read(is_private);
        if (recording) throw new RuntimeRefusal(`Already recording into ${recording.register}`);
        await deps.session().set({ [key_of(is_private)]: { register, steps: [] } satisfies Recording });
        await tell_tabs();
      }),
    // Ends the recording and answers it. The steps are the caller's to store.
    stop: (is_private: boolean) =>
      in_turn(async () => {
        const recording = await read(is_private);
        if (!recording) throw new RuntimeRefusal("Not recording a macro");
        await deps.session().remove(key_of(is_private));
        await tell_tabs();
        return recording;
      }),
    // Drops a private recording once no private window is left.
    clear_private_without_window: (has_private_window: () => Promise<boolean>) =>
      in_turn(async () => {
        if (await has_private_window()) return;
        if (await read(true)) {
          await deps.session().remove(key_of(true));
          await tell_tabs();
        }
      }),
  };
}

export type MacroRecorder = ReturnType<typeof create_macro_recorder>;

async function tell_recording_tab(is_private: boolean, id: string, message: string, kind: ToastKind): Promise<void> {
  const [tab] = (await browser.tabs.query({ active: true, lastFocusedWindow: true })).filter((each) => each.incognito === is_private);
  await show_toast_on_tab({ tab_id: tab?.id }, id, message, kind);
}

// Calls the browser at use, so the command modules load in Node for the commands.json build.
export const browser_macro_recorder = create_macro_recorder({
  session: () => browser.storage.session,
  get_command: (id) => registry.get(id),
  is_replaying,
  tell_tabs: async () => {
    const tabs = await browser.tabs.query({});
    // Not awaited: a locked tab answers through the browser module, which can take a while or never, and a recording must not wait on it.
    for (const tab of tabs) if (tab.id !== undefined) void best_effort(send_to_tab(tab.id, { type: "tree_updated" }));
  },
  tell_full: (is_private) => tell_recording_tab(is_private, "macro.full", `The macro is full at ${MAX_RECORDED_STEPS} steps, so it records no more`, "error"),
  tell_click: (is_private) => tell_recording_tab(is_private, "macro.click", "The macro does not record the click", "info"),
});
